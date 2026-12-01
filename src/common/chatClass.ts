export interface Chat {
  type: "message" | "delete" | "restore";
  alias: string; // alias of sender
  time: number;
  message?: string; // legacy HTML or escaped fallback for older clients
  markdown?: string;
  plainText?: string; // server-generated notices
  images?: ChatImage[];
  text?: string; // text content of message (for / commands)
  index?: number; // index of message
  recipients?: any;
  recipientsSummary?: string; // for display purposes
  id?: string; // id of sender -- hidden
}

export interface ChatImage {
  src: string;
  alt: string;
}

export const maxChatImageBytes = 512 * 1024;
export const chatImageTypes = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const chatImageBytes = (src: string): number | null => {
  const header = /^data:(image\/[a-z]+);base64,/.exec(src);
  if (!header || !chatImageTypes.has(header[1])) return null;
  const length = src.length - header[0].length;
  if (!length || length % 4 || length > Math.ceil(maxChatImageBytes / 3) * 4)
    return null;
  const data = src.slice(header[0].length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const bytes =
    (length * 3) / 4 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  return bytes <= maxChatImageBytes ? bytes : null;
};
