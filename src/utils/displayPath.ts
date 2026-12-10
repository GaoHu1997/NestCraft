/** CR-144：只转换用户可见/复制的路径，不参与磁盘访问或身份比较。 */
export function displayPath(value: string): string {
  if (/^[\\/]{2}\?[\\/]UNC[\\/]/i.test(value)) {
    return value.replace(/^[\\/]{2}\?[\\/]UNC[\\/]/i, "\\\\").replace(/\//g, "\\");
  }
  if (/^[\\/]{2}\?[\\/][a-z]:(?:[\\/]|$)/i.test(value)) {
    return value.slice(4).replace(/\//g, "\\");
  }
  return value;
}
