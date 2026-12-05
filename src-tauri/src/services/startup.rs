#[cfg(target_os = "windows")]
mod registration {
    use std::ffi::OsString;
    use std::io;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use windows::core::{HSTRING, Interface};
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
    };
    use windows::Win32::UI::Shell::{
        FOLDERID_Startup, IShellLinkW, SHGetKnownFolderPath, ShellLink, KF_FLAG_DONT_VERIFY, SLGP_RAWPATH,
    };
    use winreg::enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_BINARY, REG_SZ};
    use winreg::types::FromRegValue;
    use winreg::{RegKey, RegValue};

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const RUN_APPROVAL: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const LINK_APPROVAL: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder";
    const NAME: &str = "Notch";
    const LINK: &str = "Notch.lnk";
    static REGISTRATION: Mutex<()> = Mutex::new(());

    fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
        match result {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn registry_value(path: &str, name: &str) -> io::Result<Option<RegValue>> {
        optional(RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(path, KEY_QUERY_VALUE)
            .and_then(|key| key.get_raw_value(name)))
    }

    fn remove_value(path: &str, name: &str) -> io::Result<()> {
        optional(RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(path, KEY_SET_VALUE)
            .and_then(|key| key.delete_value(name)))?;
        Ok(())
    }

    fn approved(value: Option<&RegValue>) -> bool {
        // A missing value uses the Windows default. Unknown approval states are left alone.
        value.is_none_or(|v| v.vtype == REG_BINARY && matches!(v.bytes.first(), Some(2 | 6)))
    }

    fn shortcut_path() -> io::Result<PathBuf> {
        unsafe {
            let folder = SHGetKnownFolderPath(&FOLDERID_Startup, KF_FLAG_DONT_VERIFY, None)?;
            let path = PathBuf::from(OsString::from_wide(folder.as_wide())).join(LINK);
            CoTaskMemFree(Some(folder.0.cast()));
            Ok(path)
        }
    }

    fn shortcut_target(path: &Path) -> io::Result<Option<PathBuf>> {
        if !path.try_exists()? {
            return Ok(None);
        }
        unsafe {
            let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            if init != RPC_E_CHANGED_MODE {
                init.ok()?;
            }
            // Drop shell objects before releasing this thread's COM initialization.
            let target = (|| -> io::Result<PathBuf> {
                let shell_link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                let file: IPersistFile = shell_link.cast()?;
                file.Load(&HSTRING::from(path.as_os_str()), STGM_READ)?;
                let mut buffer = [0u16; 260];
                shell_link.GetPath(&mut buffer, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)?;
                let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
                Ok(PathBuf::from(OsString::from_wide(&buffer[..len])))
            })();
            if init.is_ok() {
                CoUninitialize();
            }
            target.map(Some)
        }
    }

    fn clean_exe_path(path: PathBuf) -> PathBuf {
        let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        let verbatim = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
        if wide.starts_with(&verbatim) && wide.get(5) == Some(&(b':' as u16)) {
            return PathBuf::from(OsString::from_wide(&wide[4..]));
        }
        path
    }

    fn command(path: &Path) -> io::Result<OsString> {
        let normalized = clean_exe_path(path.to_path_buf());
        let mut command = OsString::from("\"");
        command.push(&normalized);
        command.push("\"");
        if command.encode_wide().count() > 260 {
            return Err(io::Error::other("The app path exceeds the Windows sign-in command limit."));
        }
        Ok(command)
    }

    fn command_path(command: &RegValue) -> Option<PathBuf> {
        if command.vtype != REG_SZ {
            return None;
        }
        let raw = OsString::from_reg_value(command).ok()?;
        let mut wide: Vec<_> = raw.encode_wide().collect();
        while wide.first() == Some(&(b' ' as u16)) {
            wide.remove(0);
        }
        while wide.last() == Some(&(b' ' as u16)) {
            wide.pop();
        }
        let quote = b'"' as u16;
        let path = if wide.first() == Some(&quote) {
            wide.strip_prefix(&[quote])?.strip_suffix(&[quote])?
        } else {
            &wide
        };
        if path.is_empty() || path.contains(&quote) || path.contains(&0) {
            return None;
        }
        Some(clean_exe_path(PathBuf::from(OsString::from_wide(path))))
    }

    #[derive(Debug, Copy, Clone, Eq, PartialEq)]
    enum Target { Absent, Current, OtherCopy, Missing, Unknown }

    impl Target {
        fn inspect(path: &Path, current: &Path) -> Self {
            if !path.is_absolute() || !path.file_name().is_some_and(|name| name.eq_ignore_ascii_case("notch.exe")) {
                return Self::Unknown;
            }
            match std::fs::metadata(path) {
                Ok(meta) if meta.is_file() => {
                    if path == current || std::fs::canonicalize(path).ok().zip(std::fs::canonicalize(current).ok())
                        .is_some_and(|(a, b)| a == b) {
                        Self::Current
                    } else {
                        Self::OtherCopy
                    }
                }
                // A disconnected drive must not transfer its registration to a different copy.
                Err(e) if e.kind() == io::ErrorKind::NotFound
                    && path.ancestors().last().is_some_and(Path::is_dir) => Self::Missing,
                _ => Self::Unknown,
            }
        }

        fn available(self) -> bool {
            matches!(self, Self::Current | Self::OtherCopy)
        }
    }

    struct Entries {
        run: Target,
        run_approved: bool,
        link: Target,
        link_approved: bool,
    }

    fn read_link_target(current: &Path, shortcut: &Path) -> io::Result<Target> {
        if !shortcut.try_exists()? {
            return Ok(Target::Absent);
        }
        // Treat a broken or unreadable .lnk file as unknown instead of failing status checks.
        Ok(match shortcut_target(shortcut) {
            Ok(Some(path)) => Target::inspect(&clean_exe_path(path), current),
            Ok(None) | Err(_) => Target::Unknown,
        })
    }

    impl Entries {
        fn read(current: &Path, shortcut: &Path) -> io::Result<Self> {
            let run_value = registry_value(RUN, NAME)?;
            let run = match run_value.as_ref() {
                None => Target::Absent,
                Some(value) => command_path(value).map_or(Target::Unknown, |path| Target::inspect(&path, current)),
            };
            let link = read_link_target(current, shortcut)?;
            Ok(Self {
                run, link,
                run_approved: approved(registry_value(RUN_APPROVAL, NAME)?.as_ref()),
                link_approved: approved(registry_value(LINK_APPROVAL, LINK)?.as_ref()),
            })
        }

        fn enabled(&self) -> bool {
            self.run_approved && self.run.available() || self.link_approved && self.link.available()
        }

        #[cfg(any(not(dev), test))]
        fn should_reconcile(&self) -> bool {
            // Never opt in a new account, undo a Windows disable, or take another copy's entry.
            self.run_approved
                && !matches!(self.run, Target::OtherCopy | Target::Unknown)
                && !matches!(self.link, Target::OtherCopy | Target::Unknown)
                && (matches!(self.run, Target::Current | Target::Missing)
                    || self.link_approved && matches!(self.link, Target::Current | Target::Missing))
        }
    }

    fn with_registration<T>(operation: impl FnOnce() -> io::Result<T>) -> Result<T, String> {
        let _guard = REGISTRATION.lock().map_err(|error| error.to_string())?;
        operation().map_err(|error| error.to_string())
    }

    fn write_run(current: &Path) -> io::Result<()> {
        let value = command(current)?;
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey_with_flags(RUN, KEY_SET_VALUE)?;
        key.set_value(NAME, &value)
    }

    pub fn is_auto_start_enabled() -> Result<bool, String> {
        with_registration(|| {
            let current = clean_exe_path(std::env::current_exe()?);
            Ok(Entries::read(&current, &shortcut_path()?)?.enabled())
        })
    }

    #[cfg(not(dev))]
    pub fn reconcile_auto_start() -> Result<(), String> {
        with_registration(|| {
            let current = clean_exe_path(std::env::current_exe()?);
            let shortcut = shortcut_path()?;
            let entries = Entries::read(&current, &shortcut)?;
            if entries.should_reconcile() {
                if entries.run != Target::Current {
                    write_run(&current)?;
                }
                if entries.link != Target::Absent {
                    optional(std::fs::remove_file(shortcut))?;
                }
            }
            Ok(())
        })
    }

    pub fn enable_auto_start() -> Result<(), String> {
        if cfg!(dev) {
            return Err("Open the installed Notch app to enable launch at sign-in.".into());
        }
        with_registration(|| {
            let shortcut = shortcut_path()?;
            let current = clean_exe_path(std::env::current_exe()?);
            write_run(&current)?;
            if !approved(registry_value(RUN_APPROVAL, NAME)?.as_ref()) {
                remove_value(RUN_APPROVAL, NAME)?;
            }
            optional(std::fs::remove_file(shortcut))?;
            Ok(())
        })
    }

    pub fn disable_auto_start() -> Result<(), String> {
        with_registration(|| {
            optional(std::fs::remove_file(shortcut_path()?))?;
            remove_value(RUN, NAME)
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use winreg::types::ToRegValue;

        #[test]
        fn reads_windows_approvals_independently() {
            assert!(approved(None));
            for (state, enabled) in [(2, true), (3, false), (6, true), (7, false), (0xff, false)] {
                let value = RegValue { vtype: REG_BINARY, bytes: vec![state; 12] };
                assert_eq!(approved(Some(&value)), enabled);
            }
        }

        #[test]
        fn quoted_commands_preserve_the_path_and_check_the_windows_limit() {
            let path = Path::new(r"C:\Program Files\Nötch\notch.exe");
            let cmd = command(path).unwrap();
            assert_eq!(cmd, r#""C:\Program Files\Nötch\notch.exe""#);
            assert_eq!(command_path(&cmd.to_reg_value()).as_deref(), Some(path));
            let normalized_target = Path::new(r"C:\Program Files\Notch\notch.exe");
            assert_eq!(
                command_path(&r#"  "\\?\C:\Program Files\Notch\notch.exe"  "#.to_reg_value()).as_deref(),
                Some(normalized_target)
            );
            assert_eq!(clean_exe_path(PathBuf::from(r"\\?\C:\Notch\notch.exe")), PathBuf::from(r"C:\Notch\notch.exe"));
            assert!(command(Path::new(&"x".repeat(259))).is_err());
            assert!(command_path(&r#""C:\notch.exe" --extra"#.to_reg_value()).is_none());
            assert!(command_path(&"".to_reg_value()).is_none());
        }

        #[test]
        fn corrupt_startup_shortcut_does_not_fail_entry_inspection() {
            let dir = std::env::temp_dir().join(format!("notch-lnk-test-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let current = dir.join("notch.exe");
            let shortcut = dir.join("Notch.lnk");
            assert_eq!(read_link_target(&current, &shortcut).unwrap(), Target::Absent);
            std::fs::write(&shortcut, b"not-a-valid-lnk").unwrap();
            assert_eq!(read_link_target(&current, &shortcut).unwrap(), Target::Unknown);
            std::fs::remove_file(shortcut).unwrap();
            std::fs::remove_dir(dir).unwrap();
        }

        #[test]
        fn only_repairs_existing_approved_entries_for_this_copy() {
            use Target::*;
            // Run target and approval, legacy target and approval, effective state, migrate.
            for (run, run_approved, link, link_approved, enabled, migrate) in [
                (Absent, true, Absent, true, false, false),
                (Current, true, Absent, true, true, true),
                (Current, true, Current, true, true, true),
                (Current, true, Current, false, true, true),
                (Current, false, Current, true, true, false),
                (Current, false, Current, false, false, false),
                (Absent, true, Current, false, false, false),
                (Absent, true, Current, true, true, true),
                (Missing, true, Absent, true, false, true),
                (Missing, false, Absent, true, false, false),
                (Absent, true, Missing, true, false, true),
                (OtherCopy, true, Absent, true, true, false),
                (Absent, true, OtherCopy, true, true, false),
                (Unknown, true, Absent, true, false, false),
            ] {
                let entries = Entries { run, run_approved, link, link_approved };
                assert_eq!(entries.enabled(), enabled, "{run:?}, {link:?}");
                assert_eq!(entries.should_reconcile(), migrate, "{run:?}, {link:?}");
            }
        }

        #[test]
        fn checks_the_registered_target_before_reporting_it_enabled() {
            let dir = std::env::temp_dir().join(format!("notch-registration-{}", std::process::id()));
            let path = dir.join("notch.exe");
            std::fs::create_dir(&dir).unwrap();
            assert_eq!(Target::inspect(&path, &path), Target::Missing);
            std::fs::write(&path, b"test").unwrap();
            assert_eq!(Target::inspect(&path, &path), Target::Current);
            assert_eq!(Target::inspect(&path, &std::env::current_exe().unwrap()), Target::OtherCopy);
            assert_eq!(Target::inspect(&dir.join("wrong.exe"), &path), Target::Unknown);
            std::fs::remove_file(path).unwrap();
            std::fs::remove_dir(dir).unwrap();
        }
    }
}

#[cfg(target_os = "windows")]
pub use registration::*;

#[cfg(not(target_os = "windows"))]
pub fn is_auto_start_enabled() -> Result<bool, String> { Ok(false) }

#[cfg(not(target_os = "windows"))]
pub fn enable_auto_start() -> Result<(), String> { Ok(()) }

#[cfg(not(target_os = "windows"))]
pub fn disable_auto_start() -> Result<(), String> { Ok(()) }
