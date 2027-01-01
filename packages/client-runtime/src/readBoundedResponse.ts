export async function readBoundedResponse(response: Response, maxBytes: number) {
  const declared = Number(response.headers.get("content-length"));
  if (declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) {
    const bytes = new Uint8Array<ArrayBuffer>(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) return null;
    return bytes;
  }
  const reader = response.body.getReader();
  // Large signed models usually have a known length. Fill the final buffer
  // as bytes arrive instead of retaining another full copy on the phone.
  const direct =
    Number.isSafeInteger(declared) && declared > 0 && !response.headers.has("content-encoding")
      ? new Uint8Array(declared)
      : null;
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) return null;
      if (direct) {
        if (total > direct.length) return null;
        direct.set(value, total - value.byteLength);
      } else {
        chunks.push(value);
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  if (direct) return total === direct.length ? direct : null;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
