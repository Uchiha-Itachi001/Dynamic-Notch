use serde::Deserialize;
use std::sync::LazyLock;

struct ArcSamples<const N: usize> {
    corners: [[(f64, f64); N]; 4],
    ear: [(f64, f64); N],
}

impl<const N: usize> ArcSamples<N> {
    fn new() -> Self {
        let steps = (N - 1) as f64;
        let corners = [180., 270., 0., 90.].map(|start| std::array::from_fn(|i| {
            let angle = (start + i as f64 * 90. / steps).to_radians();
            (angle.cos(), angle.sin())
        }));
        let ear = std::array::from_fn(|i| {
            let angle = i as f64 * std::f64::consts::FRAC_PI_2 / steps;
            (1. - angle.sin(), 1. - angle.cos())
        });
        Self { corners, ear }
    }
}

static HIT_ARCS: LazyLock<ArcSamples<17>> = LazyLock::new(ArcSamples::new);
static CLIP_ARCS: LazyLock<ArcSamples<25>> = LazyLock::new(ArcSamples::new);

/// Logical WebView coordinates, sampled from the animated surface each frame.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotchRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub top_radius: f64,
    pub bottom_radius: f64,
    pub ear_size: f64,
}

impl NotchRegion {
    pub fn is_valid(&self) -> bool {
        [self.x, self.y, self.width, self.height, self.top_radius, self.bottom_radius, self.ear_size]
            .iter().all(|value| value.is_finite())
            && self.width > 0.0 && self.height > 0.0
            && self.width <= 16384.0 && self.height <= 16384.0
            && self.top_radius >= 0.0 && self.bottom_radius >= 0.0
            && (0.0..=32.0).contains(&self.ear_size)
    }

    /// Exact logical surface polygons used for tight pointer hit-testing.
    pub fn polygons(&self, scale: f64) -> Vec<Vec<(i32, i32)>> {
        self.build_polygons(scale, 0.0, &HIT_ARCS)
    }

    /// Padded smooth polygons for Win32 SetWindowRgn so Chromium anti-aliased
    /// edge pixels are not hard-clipped while keeping outside gaps click-through.
    pub fn clip_polygons(&self, scale: f64) -> Vec<Vec<(i32, i32)>> {
        self.build_polygons(scale, 2.0, &CLIP_ARCS)
    }

    fn build_polygons<const N: usize>(&self, scale: f64, aa_pad: f64, arcs: &ArcSamples<N>) -> Vec<Vec<(i32, i32)>> {
        let radius_scale = 1.0_f64
            .min(self.width / (2.0 * self.top_radius.max(self.bottom_radius)).max(1.0))
            .min(self.height / (self.top_radius + self.bottom_radius).max(1.0));
        let top_base = self.top_radius * radius_scale;
        let bottom_base = self.bottom_radius * radius_scale;
        let top_pad = if self.y <= 0.5 { 0.0 } else { aa_pad };
        let left = self.x - aa_pad;
        let top_y = self.y - top_pad;
        let right = self.x + self.width + aa_pad;
        let lower = self.y + self.height + aa_pad;
        let top_rx = if top_base > 0.0 { top_base + aa_pad } else { 0.0 };
        let top_ry = if top_base > 0.0 { top_base + top_pad } else { 0.0 };
        let bottom_r = if bottom_base > 0.0 { bottom_base + aa_pad } else { 0.0 };

        let pixel = |x: f64, y: f64| ((x * scale).round() as i32, (y * scale).round() as i32);
        let mut body = Vec::with_capacity(N * 4);
        let corners = [
            (left + top_rx, top_y + top_ry, top_rx, top_ry),
            (right - top_rx, top_y + top_ry, top_rx, top_ry),
            (right - bottom_r, lower - bottom_r, bottom_r, bottom_r),
            (left + bottom_r, lower - bottom_r, bottom_r, bottom_r),
        ];
        for ((cx, cy, rx, ry), arc) in corners.into_iter().zip(&arcs.corners) {
            if rx == 0.0 && ry == 0.0 {
                body.push(pixel(cx, cy));
                continue;
            }
            for &(cos, sin) in arc {
                body.push(pixel(cx + rx * cos, cy + ry * sin));
            }
        }

        let mut polygons = vec![body];
        let ear = self.ear_size;
        if ear > 0.0 {
            // Concave quarter-circle fillets; shifted outward by aa_pad for smooth edges.
            for (body_edge, padded_edge, direction) in [
                (self.x, left, -1.0),
                (self.x + self.width, right, 1.0),
            ] {
                let mut wing = Vec::with_capacity(N + 3);
                wing.push(pixel(body_edge, top_y));
                if aa_pad > 0.0 {
                    wing.push(pixel(padded_edge + direction * ear, top_y));
                }
                for &(dx, dy) in &arcs.ear {
                    wing.push(pixel(
                        padded_edge + direction * ear * dx,
                        top_y + aa_pad + ear * dy,
                    ));
                }
                if aa_pad > 0.0 {
                    wing.push(pixel(body_edge, top_y + aa_pad + ear));
                }
                polygons.push(wing);
            }
        }

        polygons
    }
}

pub fn polygon_contains(polygon: &[(i32, i32)], x: i32, y: i32) -> bool {
    let mut inside = false;
    let mut previous = polygon[polygon.len() - 1];
    for &(px, py) in polygon {
        let (qx, qy) = previous;
        if (py > y) != (qy > y)
            && (x as f64) < (qx - px) as f64 * (y - py) as f64 / (qy - py) as f64 + px as f64 {
            inside = !inside;
        }
        previous = (px, py);
    }
    inside
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pill() -> NotchRegion {
        NotchRegion { x: 500.0, y: 9.0, width: 136.0, height: 30.0,
            top_radius: 15.0, bottom_radius: 15.0, ear_size: 0.0 }
    }

    fn contains(region: &NotchRegion, scale: f64, x: f64, y: f64) -> bool {
        region.polygons(scale).iter().any(|polygon|
            polygon_contains(polygon, (x * scale).round() as i32, (y * scale).round() as i32))
    }

    #[test]
    fn detached_pill_leaves_gap_corners_and_surroundings_accessible_at_all_scales() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let region = pill();
            assert!(contains(&region, scale, 568.0, 24.0));
            for (x, y) in [(568.0, 4.0), (501.0, 10.0), (501.0, 38.0), (568.0, 42.0), (640.0, 24.0)] {
                assert!(!contains(&region, scale, x, y), "blocked transparent point {x},{y} at {scale}");
            }
        }
    }

    #[test]
    fn expanded_and_mid_animation_shapes_never_capture_the_rest_of_the_screen() {
        for (width, height) in [(136.0, 30.0), (220.0, 86.0), (312.0, 136.0)] {
            let region = NotchRegion { width, height, top_radius: 22.0, bottom_radius: 22.0, ..pill() };
            assert!(contains(&region, 1.5, 550.0, 24.0));
            assert!(!contains(&region, 1.5, 550.0, 9.0 + height + 2.0));
            assert!(!contains(&region, 1.5, 100.0, 100.0));
        }
    }

    #[test]
    fn notch_ears_follow_the_concave_outline() {
        let region = NotchRegion { y: 0.0, top_radius: 0.0, ear_size: 8.0, ..pill() };
        assert!(contains(&region, 2.0, 498.0, 1.0));
        assert!(!contains(&region, 2.0, 493.0, 6.0));
        assert!(!contains(&region, 2.0, 498.0, 10.0));
        assert!(contains(&region, 2.0, 638.0, 1.0));
        assert!(!contains(&region, 2.0, 643.0, 6.0));
    }

    #[test]
    fn immersive_lyrics_can_use_the_entire_display() {
        let region = NotchRegion {
            x: 0.0, y: 0.0, width: 5120.0, height: 2160.0,
            top_radius: 0.0, bottom_radius: 0.0, ear_size: 0.0,
        };
        assert!(region.is_valid());
        assert!(contains(&region, 1.0, 5119.0, 2159.0));
        assert!(!contains(&region, 1.0, 5121.0, 2159.0));
    }

    #[test]
    fn invalid_geometry_is_rejected() {
        assert!(!NotchRegion { width: f64::NAN, ..pill() }.is_valid());
        assert!(!NotchRegion { height: -1.0, ..pill() }.is_valid());
        assert!(!NotchRegion { ear_size: 100.0, ..pill() }.is_valid());
    }

    #[test]
    fn clip_polygons_preserve_aa_halo_for_smooth_edges_while_keeping_gaps_click_through() {
        let circle = NotchRegion {
            x: 700.0, y: 9.0, width: 30.0, height: 30.0,
            top_radius: 15.0, bottom_radius: 15.0, ear_size: 0.0,
        };
        let contains_clip = |x: f64, y: f64| {
            circle.clip_polygons(1.25).iter().any(|polygon|
                polygon_contains(polygon, (x * 1.25).round() as i32, (y * 1.25).round() as i32))
        };
        // Anti-aliasing fringe (~1px outside 15px circle) must not be hard-clipped by SetWindowRgn.
        assert!(contains_clip(715.0, 8.2), "top AA edge must remain unclipped");
        assert!(contains_clip(715.0, 39.8), "bottom AA edge must remain unclipped");
        assert!(contains_clip(699.2, 24.0), "left AA edge must remain unclipped");
        assert!(contains_clip(730.8, 24.0), "right AA edge must remain unclipped");
        // Surrounding desktop and 8px split gap stay click-through.
        assert!(!contains_clip(715.0, 4.0));
        assert!(!contains_clip(695.0, 24.0));
        assert!(!contains_clip(701.0, 10.0));
    }
}
