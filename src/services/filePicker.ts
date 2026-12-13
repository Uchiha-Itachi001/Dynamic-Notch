// The native outside-click monitor also sees clicks inside Windows file dialogs.
// Keep the owning tool mounted until the dialog returns a selection or is cancelled.
let active = false;
export function filePickerOpen() { return active; }

export async function withFilePicker<T>(choose: () => Promise<T>): Promise<T> {
  active = true;
  try { return await choose(); }
  finally { active = false; }
}

export function chooseFiles(input: HTMLInputElement | null) {
  if (!input) return;
  void withFilePicker(() => new Promise<void>((resolve, reject) => {
    function done() {
      input?.removeEventListener("cancel", done);
      input?.removeEventListener("change", done);
      resolve();
    }
    input.addEventListener("cancel", done);
    input.addEventListener("change", done);
    try { input.click(); } catch (error) { reject(error); done(); }
  }));
}
