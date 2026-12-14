// Saving Settings, and taking a failed save back. The saver remembers the settings as they last reached the disk, so a
// failed save (even one that overlapped another) returns to that copy, and a save made on the owner's behalf in the
// background (the request desk putting its old port back) keeps that copy current.
export interface SettingsSaverDeps<T extends object> {
  store: { write(name: string, value: unknown): Promise<void> };
  get: () => T;
  set: (value: T) => void;
  /** The settings at start. */
  initial: T;
  log?: { warn: (message: string, extra?: unknown) => void };
}

export interface SettingsSaver<T extends object> {
  /** Makes `next` the settings and saves it. When the disk refuses, the settings go back to the last saved copy and the error goes on. */
  save(next: T): Promise<void>;
  /** Saves the settings as they are now (they were changed in place). */
  saveCurrent(): Promise<void>;
  /** The same, for a caller that cannot wait: a refusal is logged and the settings go back to the last saved copy. */
  saveCurrentInBackground(): void;
}

export function createSettingsSaver<T extends object>(deps: SettingsSaverDeps<T>): SettingsSaver<T> {
  let durable: T = structuredClone(deps.initial);
  const save = async (next: T): Promise<void> => {
    deps.set(next);
    try {
      await deps.store.write('settings', deps.get());
    } catch (err) {
      deps.set(structuredClone(durable)); // the save failed: back to the last copy that reached the disk
      throw err;
    }
    durable = structuredClone(deps.get());
  };
  return {
    save,
    saveCurrent: () => save(deps.get()),
    saveCurrentInBackground() {
      save(deps.get()).catch((err) => deps.log?.warn('Could not save the settings after the request form kept its old port.', err));
    },
  };
}
