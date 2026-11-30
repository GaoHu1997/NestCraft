/// <reference lib="webworker" />
import * as UTIF from 'utif';
let source: ArrayBuffer;
let pages: UTIF.IFD[] = [];
self.onmessage = (event: MessageEvent<{ bytes?: ArrayBuffer; page?: number }>) => {
  try {
    if (event.data.bytes) {
      source = event.data.bytes;
      pages = UTIF.decode(source).filter(ifd => ifd.t256 && ifd.t257);
      if (!pages.length || pages.length > 1000) throw new Error('TIFF没有图像页或超过1000页');
    }
    const page = event.data.page ?? 0, ifd = pages[page];
    if (!ifd) throw new Error('TIFF页码无效');
    const width = Number((ifd.t256 as number[])[0]), height = Number((ifd.t257 as number[])[0]);
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width * height > 32000000) throw new Error('TIFF单页超过3200万像素查看预算');
    // Decode a fresh IFD; release the previous page's RGBA buffer after transfer.
    const fresh = { ...ifd };
    UTIF.decodeImage(source, fresh);
    const rgba = UTIF.toRGBA8(fresh);
    self.postMessage({ page, pages: pages.length, width: fresh.width, height: fresh.height, rgba }, [rgba.buffer]);
  } catch (error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
};
