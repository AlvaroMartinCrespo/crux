import { lstat, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** Validate a descendant path lexically before accessing the filesystem. */
export function containedPath(root: string, file: string): string {
  const path = resolve(file);
  const child = relative(resolve(root), path);
  if (
    !child ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  )
    throw new Error("The file must be inside the download folder.");
  return path;
}

/** Reject existing symlink ancestors, including a symlink at the final path. */
export async function assertSafeDestination(
  root: string,
  file: string,
): Promise<void> {
  const path = containedPath(root, file);
  const base = await realpath(root);
  let current = path;
  while (current !== resolve(root)) {
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink())
        throw new Error(
          "Symbolic links are not allowed in download file paths.",
        );
      containedPath(base, await realpath(current));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    current = dirname(current);
  }
}

/** Delete only a tracked regular file; never recursively delete folders or follow symlinks. */
export async function deleteTrackedFile(
  root: string,
  file: string,
): Promise<void> {
  await assertSafeDestination(root, file);
  try {
    const info = await lstat(file);
    if (!info.isFile())
      throw new Error("Only tracked regular files can be deleted.");
    await unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
