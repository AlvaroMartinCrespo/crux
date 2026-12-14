/** Nombre de archivo seguro a partir de las cabeceras o de la URL (tarea 1.9). */
export function fileNameFrom(
  url: string,
  contentDisposition?: string,
): string | undefined {
  const header = contentDisposition ?? "";
  const extended = /filename\*\s*=\s*utf-8''([^;]+)/i.exec(header)?.[1];
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  let fromUrl: string | undefined;
  try {
    fromUrl = new URL(url).pathname.split("/").pop();
  } catch {
    fromUrl = undefined;
  }
  return (
    sanitize(decode(extended)) ??
    sanitize(plain?.[1] ?? plain?.[2]) ??
    sanitize(decode(fromUrl))
  );
}

function decode(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Evita rutas (`../`), caracteres de control y nombres vacíos. */
function sanitize(name: string | undefined): string | undefined {
  const base = name?.split(/[/\\]/).pop() ?? "";
  const clean = [...base]
    .filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
    .join("")
    .trim();
  return clean === "" || clean === "." || clean === ".." ? undefined : clean;
}
