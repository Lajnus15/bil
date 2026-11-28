/** Spara eller dela en fil från telefonen – i webbläsaren (PWA) och i Android-appen. */
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { isNative } from './native';

export function canShareFiles(): boolean {
  if (isNative) return true;
  try {
    const f = new File(['x'], 'x.pdf', { type: 'application/pdf' });
    return !!navigator.canShare?.({ files: [f] });
  } catch {
    return false;
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',', 2)[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Sparar filen. Returnerar en beskrivning av var den hamnade (för en bekräftelse). */
export async function download(blob: Blob, filename: string): Promise<string> {
  if (isNative) {
    const data = await blobToBase64(blob);
    try {
      await Filesystem.writeFile({ path: `Körjournal/${filename}`, data, directory: Directory.Documents, recursive: true });
      return `Sparad i Dokument/Körjournal`;
    } catch {
      // Vissa telefoner tillåter inte appar att skriva i Dokument – låt användaren välja plats via dela-menyn.
      await share(blob, filename, filename);
      return 'Välj var filen ska sparas';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return 'Nedladdad';
}

/** Öppnar Androids dela-meny; faller tillbaka på nedladdning. Returnerar false om användaren avbröt. */
export async function share(blob: Blob, filename: string, title: string): Promise<boolean> {
  if (isNative) {
    const data = await blobToBase64(blob);
    const res = await Filesystem.writeFile({ path: `share/${filename}`, data, directory: Directory.Cache, recursive: true });
    try {
      await Share.share({ title, files: [res.uri], dialogTitle: title });
      return true;
    } catch {
      return false;   // användaren avbröt
    }
  }
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return true;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return false;
    }
  }
  await download(blob, filename);
  return true;
}
