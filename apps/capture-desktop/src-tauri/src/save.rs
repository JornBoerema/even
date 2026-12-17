use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::PathBuf;

/// Only an explicit save dialog can approve overwriting a file. For automatic
/// saves, reserve the name atomically, including when two editors save together.
pub fn write(path: PathBuf, png: &[u8], automatic: bool) -> Result<PathBuf, String> {
    if !automatic {
        fs::write(&path, png).map_err(|e| e.to_string())?;
        return Ok(path);
    }

    let folder = path.parent().ok_or("Missing save folder")?;
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let stem = path.file_stem().ok_or("Missing file name")?.to_string_lossy();
    let ext = path.extension().map_or("png".into(), |e| e.to_string_lossy());
    let mut candidate = path.clone();
    let mut n = 2;
    loop {
        match File::create_new(&candidate) {
            Ok(mut file) => {
                if let Err(error) = file.write_all(png) {
                    drop(file);
                    let _ = fs::remove_file(&candidate);
                    return Err(error.to_string());
                }
                return Ok(candidate);
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                candidate = folder.join(format!("{stem} ({n}).{ext}"));
                n += 1;
            }
            Err(error) => return Err(error.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_saves_preserve_existing_files() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let target = dir.join("Screenshot.png");
        let first = write(target.clone(), b"first", true).unwrap();
        let second = write(target.clone(), b"second", true).unwrap();
        assert_eq!(second, dir.join("Screenshot (2).png"));
        assert_eq!(fs::read(first).unwrap(), b"first");
        assert_eq!(fs::read(second).unwrap(), b"second");
        write(target.clone(), b"approved", false).unwrap();
        assert_eq!(fs::read(target).unwrap(), b"approved");
        fs::remove_dir_all(dir).unwrap();
    }
}
