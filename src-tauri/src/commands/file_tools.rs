use super::shortcuts::{validate_shortcut_file, validate_shortcut_path};
use serde::Serialize;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MAX_ENTRIES: usize = 2000;
const MAX_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    path: String,
    before: u64,
    after: u64,
    folder: bool,
}

fn destination(input: &Path, suffix: &str, extension: &str, index: u32) -> Result<PathBuf> {
    let mut name = input.file_stem().ok_or("Choose a named file or folder.")?.to_os_string();
    name.push(suffix);
    if index > 1 { name.push(format!(" ({index})")); }
    if !extension.is_empty() { name.push(format!(".{extension}")); }
    Ok(input.with_file_name(name))
}

// Reserve a fresh path atomically. Clean up only the new output on a failed write.
pub(super) fn save_copy(input: &Path, suffix: &str, ext: &str, write: impl FnOnce(&mut File) -> Result<()>) -> Result<PathBuf> {
    for i in 1..=999 {
        let path = destination(input, suffix, ext, i)?;
        let mut file = match File::create_new(&path) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            other => other?,
        };
        let result = write(&mut file).and_then(|_| Ok(file.flush()?));
        drop(file);
        if let Err(error) = result {
            let _ = fs::remove_file(&path);
            return Err(error);
        }
        return Ok(path);
    }
    Err("No available output name.".into())
}

fn check_size(count: usize, bytes: u64) -> Result<()> {
    if count > MAX_ENTRIES || bytes > MAX_BYTES {
        return Err("ZIP limit reached (2,000 entries or 512 MB).".into());
    }
    Ok(())
}

fn collect(path: &Path, entries: &mut Vec<PathBuf>, total: &mut u64, depth: usize) -> Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if depth > 48 || meta.file_attributes() & 0x400 != 0 || !(meta.is_dir() || meta.is_file()) {
        return Err("Skip linked, cloud-only or deeply nested folders before archiving.".into());
    }
    *total = total.saturating_add(meta.len());
    check_size(entries.len() + 1, *total)?;
    entries.push(path.into());
    if meta.is_dir() {
        for item in fs::read_dir(path)? { collect(&item?.path(), entries, total, depth + 1)?; }
    }
    Ok(())
}

fn compress(input: &Path) -> Result<Output> {
    let mut entries = Vec::new();
    let mut before = 0;
    let parent = input.parent().ok_or("Choose a file or folder, not a drive.")?;
    collect(input, &mut entries, &mut before, 0)?;
    let out = save_copy(input, if input.is_dir() { "" } else { "-archive" }, "zip", |file| {
        let mut archive = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let mut written = 0;
        for path in entries {
            let name = path.strip_prefix(parent)?.to_str().ok_or("Unsupported file name.")?.replace('\\', "/");
            if path.is_dir() {
                archive.add_directory(name, opts)?;
            } else {
                archive.start_file(name, opts)?;
                let mut source = File::open(path)?.take(MAX_BYTES - written + 1);
                written += io::copy(&mut source, &mut archive)?;
                check_size(0, written)?;
            }
        }
        archive.finish()?;
        Ok(())
    })?;
    Ok(Output { path: out.to_string_lossy().into_owned(), folder: false, before, after: out.metadata()?.len() })
}

fn safe_entry(path: &Path) -> bool {
    !path.as_os_str().is_empty() && path.components().count() <= 48 && path.components().all(|part| {
        let Component::Normal(name) = part else { return false };
        let name = name.to_string_lossy();
        let stem = name.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
        !name.contains([':', '\0']) && !name.ends_with(['.', ' '])
            && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
            && !(stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")))
    })
}

fn extract_to(archive: &mut ZipArchive<File>, root: &Path) -> Result<u64> {
    let mut after = 0;
    for i in 0..archive.len() {
        let entry = archive.by_index(i)?;
        let name = entry.enclosed_name().filter(|n| safe_entry(n)).ok_or("Unsafe ZIP entry name.")?;
        if entry.is_symlink() { return Err("This archive contains a symbolic link.".into()); }
        check_size(i + 1, entry.size().saturating_add(after))?;
        let path = root.join(name);
        let dir = if entry.is_dir() { path.as_path() } else { path.parent().ok_or("Missing ZIP directory.")? };
        let mut current = root.to_owned();
        for part in dir.strip_prefix(root)?.components() {
            current.push(part);
            match fs::create_dir(&current) {
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    let meta = fs::symlink_metadata(&current)?;
                    if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
                        return Err("Unsafe archive path.".into());
                    }
                }
                other => other?,
            }
        }
        if !entry.is_dir() {
            let mut dest = File::create_new(path)?;
            after += io::copy(&mut entry.take(MAX_BYTES - after + 1), &mut dest)?;
            check_size(i + 1, after)?;
        }
    }
    Ok(after)
}

fn extract(input: &Path) -> Result<Output> {
    let before = input.metadata()?.len();
    check_size(0, before)?;
    let mut archive = ZipArchive::new(File::open(input)?)?;
    check_size(archive.len(), 0)?;
    for i in 1..=999 {
        let out = destination(input, "-extracted", "", i)?;
        match fs::create_dir(&out) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            other => other?,
        }
        match extract_to(&mut archive, &out) {
            Ok(after) => return Ok(Output { path: out.to_string_lossy().into_owned(), folder: true, before, after }),
            Err(error) => {
                let _ = fs::remove_dir_all(out);
                return Err(error);
            }
        }
    }
    Err("No available folder name.".into())
}

#[tauri::command]
pub async fn hub_archive(path: String, unpack: bool) -> std::result::Result<Output, String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_shortcut_path(&path)?;
        let input = Path::new(&path);
        let result = if unpack {
            validate_shortcut_file(&path)?;
            extract(input)
        } else { compress(input) };
        result.map_err(|error| error.to_string())
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zip_round_trip_and_collision() {
        let dir = std::env::temp_dir().join(format!("notch-zip-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let source = dir.join("notes.txt");
        fs::write(&source, b"original").unwrap();
        let a = compress(&source).unwrap();
        let b = compress(&source).unwrap();
        assert_ne!(a.path, b.path);
        let unzipped = extract(Path::new(&a.path)).unwrap();
        assert_eq!(fs::read(Path::new(&unzipped.path).join("notes.txt")).unwrap(), b"original");
        assert_eq!(fs::read(source).unwrap(), b"original");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_unsafe_windows_entries() {
        for name in ["../out", "foo/../x", "C:/here", "bad:stream", "x/CON.txt", "AUX", "name."] {
            assert!(!safe_entry(Path::new(name)), "{name}");
        }
        assert!(safe_entry(Path::new("sub/file.txt")));
    }
}
