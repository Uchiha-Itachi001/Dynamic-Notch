use super::{file_tools::save_copy, shortcuts::validate_shortcut_file};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{codecs::jpeg::JpegEncoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, RgbaImage};
use serde::Serialize;
use std::{io::{Cursor, Write}, path::Path, sync::Mutex};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
static PROCESSING: Mutex<()> = Mutex::new(());

pub(super) fn decode(mut decoder: impl ImageDecoder) -> Result<DynamicImage> {
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 || w > 16384 || h > 16384 || u64::from(w) * u64::from(h) > 25_000_000 {
        return Err("Choose an image up to 25 megapixels.".into());
    }
    let mut limits = Limits::default();
    limits.max_alloc = Some(220 * 1024 * 1024);
    decoder.set_limits(limits)?;
    let orientation = decoder.orientation()?;
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    Ok(img)
}

pub(super) fn png(image: &DynamicImage) -> Result<Vec<u8>> {
    let mut out = Cursor::new(Vec::new());
    image.write_to(&mut out, ImageFormat::Png)?;
    Ok(out.into_inner())
}

pub(super) fn thumbnail(image: &DynamicImage) -> Result<String> {
    let thumb = image.thumbnail(384, 256);
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(png(&thumb)?)))
}

// Only erase pixels connected to the edges. A similarly colored area inside
// the subject should survive even if it matches the background exactly.
fn cutout(mut image: RgbaImage, tolerance: u8) -> Result<RgbaImage> {
    let (w, h) = image.dimensions();
    let edges = (0..w).flat_map(|x| [(x, 0), (x, h - 1)])
        .chain((0..h).flat_map(|y| [(0, y), (w - 1, y)]));
    let mut buckets = std::collections::BTreeMap::new();
    for (x,y) in edges.clone() {
        let [r,g,b,a] = image.get_pixel(x,y).0;
        if a == 0 { continue; }
        let (count, sum) = buckets.entry([r / 16,g / 16,b / 16]).or_insert((0u32, [0u32; 3]));
        *count += 1;
        for (i, c) in [r,g,b].iter().enumerate() { sum[i] += u32::from(*c); }
    }
    let (count, sum) = buckets.values().max_by_key(|(count, _)| *count).ok_or("The border is already transparent.")?;
    let bg = sum.map(|v| (v / count) as i32);
    let limit = 3 * i32::from(tolerance).pow(2);
    let mut pending = std::collections::VecDeque::from_iter(edges);
    let mut removed = 0usize;
    while let Some((x,y)) = pending.pop_front() {
        let pixel = image.get_pixel_mut(x,y);
        if pixel[3] == 0 { continue; }
        let delta: i32 = (0..3).map(|i| (i32::from(pixel[i]) - bg[i]).pow(2)).sum();
        if delta > limit { continue; }
        pixel[3] = 0;
        removed += 1;
        if x > 0 { pending.push_back((x-1,y)); }
        if y > 0 { pending.push_back((x,y-1)); }
        if x+1 < w { pending.push_back((x+1,y)); }
        if y+1 < h { pending.push_back((x,y+1)); }
    }
    if removed == 0 || removed == (w * h) as usize { return Err("Adjust sensitivity or use a more distinct background.".into()); }
    Ok(image)
}

// Single-page PDF. Embed the encoded JPEG directly without another conversion.
fn pdf(jpeg: &[u8], width: u32, height: u32) -> Result<Vec<u8>> {
    let ratio = (792.0 / width.max(height) as f64).min(1.0);
    let w = (width as f64 * ratio).max(1.0).round() as u32;
    let h = (height as f64 * ratio).max(1.0).round() as u32;
    let draw = format!("q {w} 0 0 {h} 0 0 cm /Picture Do Q\n");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Resources << /XObject << /Picture 4 0 R >> >> /Contents 5 0 R >>"),
        format!("<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream", jpeg.len()),
        format!("<< /Length {} >>\nstream\n{draw}endstream", draw.len()),
    ];
    let mut data = b"%PDF-1.4\n%\xFF\xFF\xFF\xFF\n".to_vec();
    let mut positions = vec![];
    for (i, object) in objects.iter().enumerate() {
        positions.push(data.len());
        writeln!(data, "{} 0 obj\n{object}", i + 1)?;
        if i == 3 {
            data.write_all(jpeg)?;
            writeln!(data, "\nendstream")?;
        }
        writeln!(data, "endobj")?;
    }
    let xref = data.len();
    writeln!(data,"xref\n0 6\n0000000000 65535 f ")?;
    for pos in positions { writeln!(data,"{pos:010} 00000 n ")?; }
    writeln!(data,"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF")?;
    Ok(data)
}

fn encode(img: &DynamicImage, format: &str, quality: u8) -> Result<Vec<u8>> {
    match format {
        "png" => png(img),
        "webp" => {
            let mut bytes = Cursor::new(Vec::new());
            img.write_to(&mut bytes, ImageFormat::WebP)?;
            Ok(bytes.into_inner())
        }
        "jpg" | "pdf" => {
            let mut bytes = Vec::new();
            let mut rgb = image::RgbImage::new(img.width(), img.height());
            for (dest, source) in rgb.pixels_mut().zip(img.to_rgba8().pixels()) {
                let a = u16::from(source[3]);
                for i in 0..3 { dest[i] = ((u16::from(source[i]) * a + 255 * (255 - a)) / 255) as u8; }
            }
            JpegEncoder::new_with_quality(&mut bytes, quality.clamp(10, 100)).encode_image(&rgb)?;
            if format == "pdf" { pdf(&bytes, img.width(), img.height()) } else { Ok(bytes) }
        }
        _ => Err("Unsupported file format.".into()),
    }
}

#[derive(Serialize)]
pub struct Conversion {
    before: u64, after: usize, preview: String, path: Option<String>, width: u32, height: u32,
}

fn process(path: &str, format: &str, quality: u8, scale: u8, tolerance: Option<u8>, save: bool) -> Result<Conversion> {
    let _guard = PROCESSING.lock().map_err(|_| "Image tools unavailable.")?;
    let before = validate_shortcut_file(path)?.len();
    if before > 64 * 1024 * 1024 { return Err("Choose an image under 64 MB.".into()); }
    let mut img = decode(ImageReader::open(path)?.with_guessed_format()?.into_decoder()?)?;
    let scale = u32::from(scale.clamp(10, 100));
    if scale < 100 {
        img = img.resize((img.width()*scale/100).max(1), (img.height()*scale/100).max(1), image::imageops::FilterType::Triangle);
    }
    let (format, suffix) = if let Some(threshold) = tolerance {
        img = DynamicImage::ImageRgba8(cutout(img.into_rgba8(), threshold.min(120))?);
        ("png", "-cutout")
    } else { (format, "-converted") };
    let bytes = encode(&img, format, quality)?;
    let preview = if format == "jpg" { thumbnail(&image::load_from_memory(&bytes)?)? } else { thumbnail(&img)? };
    let output = if save {
        Some(save_copy(Path::new(path), suffix, format, |file| Ok(file.write_all(&bytes)?))?.to_string_lossy().into_owned())
    } else { None };
    Ok(Conversion { path: output, preview, before, after: bytes.len(), width: img.width(), height: img.height() })
}

#[tauri::command]
pub async fn hub_image(path: String, format: String, quality: u8, scale: u8, tolerance: Option<u8>, save: bool) -> std::result::Result<Conversion, String> {
    tauri::async_runtime::spawn_blocking(move || {
        process(&path, &format, quality, scale, tolerance, save).map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_enclosed_color() {
        let mut img = RgbaImage::from_pixel(7,7,image::Rgba([255; 4]));
        for i in 1..6 {
            for j in 1..6 { img.put_pixel(i,j,image::Rgba([0,0,0,255])); }
        }
        img.put_pixel(3,3,image::Rgba([255;4]));
        let result = cutout(img, 20).unwrap();
        assert_eq!(result.get_pixel(0,0)[3], 0);
        assert_eq!(result.get_pixel(3,3)[3], 255);
    }

    #[test]
    fn local_exports_round_trip() {
        let img = DynamicImage::new_rgba8(12, 16);
        for ext in ["jpg", "webp", "png"] {
            let bytes = encode(&img, ext, 80).unwrap();
            assert_eq!(image::load_from_memory(&bytes).unwrap().height(), 16);
        }
        let bytes = encode(&img, "pdf", 80).unwrap();
        assert!(bytes.starts_with(b"%PDF-1.4") && bytes.ends_with(b"%%EOF\n"));
        assert!(encode(&img, "../bad", 90).is_err());
    }
}
