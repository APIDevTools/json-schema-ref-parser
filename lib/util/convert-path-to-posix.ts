export default function convertPathToPosix(filePath: string) {
  // Extended-length Windows paths require their original separators.
  return filePath.startsWith("\\\\?\\") ? filePath : filePath.replaceAll("\\", "/");
}
