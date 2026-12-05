import type { SecureItems, TextFile } from './device-storage';

/** In-memory stand-ins for expo-secure-store and an expo-file-system File (tests only). */
export function memorySecure(): SecureItems & {
  items: Map<string, { value: string; options: object | undefined }>;
} {
  const items = new Map<string, { value: string; options: object | undefined }>();
  return {
    items,
    getItemAsync: (k) => Promise.resolve(items.get(k)?.value ?? null),
    setItemAsync: (k, value, options) => {
      items.set(k, { value, options });
      return Promise.resolve();
    },
    deleteItemAsync: (k) => {
      items.delete(k);
      return Promise.resolve();
    },
  };
}

export function memoryFile(): TextFile & { content: string | null } {
  const f = {
    content: null as string | null,
    get exists() {
      return f.content !== null;
    },
    text: () => Promise.resolve(f.content ?? ''),
    write: (c: string) => {
      f.content = c;
    },
    delete: () => {
      f.content = null;
    },
  };
  return f;
}
