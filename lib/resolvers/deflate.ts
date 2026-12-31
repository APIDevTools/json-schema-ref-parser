import type * as NodeStream from "node:stream";
import type * as Zlib from "node:zlib";

/** Some HTTP servers label raw DEFLATE streams as deflate, without the zlib wrapper. */
export function createDeflateDecoder(
  zlib: Pick<typeof Zlib, "createInflate" | "createInflateRaw">,
  Duplex: typeof NodeStream.Duplex,
): NodeStream.Duplex {
  let decoder: NodeStream.Transform | undefined;
  return new Duplex({
    read() {
      decoder?.resume();
    },
    write(chunk: Buffer, encoding, callback) {
      if (!decoder) {
        if (chunk.length === 0) {
          callback();
          return;
        }
        decoder = (chunk.readUInt8(0) & 0x0f) === 0x08 ? zlib.createInflate() : zlib.createInflateRaw();
        decoder.on("data", (decoded: Buffer) => {
          if (!this.push(decoded)) {
            decoder?.pause();
          }
        });
        decoder.on("end", () => this.push(null));
        decoder.on("error", (error) => this.destroy(error));
      }
      decoder.write(chunk, encoding, callback);
    },
    final(callback) {
      if (decoder) {
        decoder.end(callback);
      } else {
        this.push(null);
        callback();
      }
    },
    destroy(error, callback) {
      decoder?.destroy();
      callback(error);
    },
  });
}
