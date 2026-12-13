use tauri::WebviewWindow;
use windows::{
    ApplicationModel::DataTransfer::{DataRequestedEventArgs, DataTransferManager},
    core::{factory, AgileReference, Interface, HSTRING, Ref},
    Foundation::TypedEventHandler,
    Storage::{IStorageItem, StorageFile},
    Win32::{Foundation::HWND, System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
        UI::Shell::IDataTransferManagerInterop},
};

thread_local! {
    static PREVIOUS: std::cell::RefCell<Option<(DataTransferManager, i64)>> = const { std::cell::RefCell::new(None) };
}

fn show(hwnd: HWND, file: AgileReference<StorageFile>) -> windows::core::Result<()> {
    let interop = factory::<DataTransferManager, IDataTransferManagerInterop>()?;
    let manager: DataTransferManager = unsafe { interop.GetForWindow(hwnd) }?;
    if let Some((last, token)) = PREVIOUS.with(|prev| prev.take()) {
        let _ = last.RemoveDataRequested(token);
    }
    let token = manager.DataRequested(&TypedEventHandler::new(move |_, args: Ref<DataRequestedEventArgs>| {
        if let Some(args) = args.as_ref() {
            let file = file.resolve()?;
            let data = args.Request()?.Data()?;
            data.Properties()?.SetTitle(&file.Name()?)?;
            let items: windows_collections::IIterable<IStorageItem> = vec![Some(file.cast()?)].into();
            data.SetStorageItemsReadOnly(&items)?;
        }
        Ok(())
    }))?;
    PREVIOUS.with(|prev| prev.replace(Some((manager, token))));
    unsafe { interop.ShowShareUIForWindow(hwnd) }
}

// Windows owns the picker. No destination is selected or sent to automatically.
#[tauri::command]
pub async fn hub_share(window: WebviewWindow, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        super::shortcuts::validate_shortcut_file(&path)?;
        let initialized = unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_ok();
        let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path)).and_then(|op| op.get())
            .and_then(|file| AgileReference::new(&file));
        if initialized { unsafe { RoUninitialize() }; }
        let file = file.map_err(|e| e.to_string())?;
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as usize;
        let (tx, rx) = std::sync::mpsc::channel();
        window.run_on_main_thread(move || {
            let _ = tx.send(show(HWND(hwnd as _), file).map_err(|e| e.to_string()));
        }).map_err(|e| e.to_string())?;
        rx.recv().map_err(|e| e.to_string())?
    }).await.map_err(|e| e.to_string())?
}
