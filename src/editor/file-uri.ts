export const uriOf = (path: string) =>
  `file:///${path
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .split("/")
    .map(encodeURIComponent)
    .join("/")
    .replace(/^([a-z])%3A/i, (_, drive: string) => `${drive.toUpperCase()}:`)}`;

export const pathOf = (uri: string) =>
  decodeURIComponent(uri.replace(/^file:\/\//i, "")).replace(
    /^\/([a-z]):/i,
    (_, drive: string) => `${drive.toUpperCase()}:`,
  );
