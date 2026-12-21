export function cityTexture(gl: WebGL2RenderingContext, redraw: () => void, url: URL, slot: number, panorama = false) {
  const texture = gl.createTexture();
  const controller = new AbortController();
  let ready = false, uploaded = false, disposed = false;
  let bitmap: ImageBitmap | undefined;
  let image: HTMLImageElement | undefined;

  // An HTMLImageElement can be synchronously decoded by both
  // createImageBitmap(image) and texImage2D. Let the browser decode the
  // compressed bytes off the render path. All URLs are local bundle assets.
  async function load() {
    if (!texture) return;
    if (typeof createImageBitmap === "function" && /^https?:$/.test(url.protocol) && url.origin === globalThis.location?.origin) {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (response.ok && !disposed) bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: "none" });
      } catch { /* Image loading remains available in restricted WebViews. */ }
      if (disposed) { bitmap?.close(); bitmap = undefined; return; }
      if (bitmap) { ready = true; redraw(); return; }
    }
    image = new Image();
    image.onload = () => { ready = true; redraw(); };
    image.decoding = "async";
    image.src = url.href;
  }
  void load();

  function bind(uniforms: { sampler: WebGLUniformLocation | null; available: WebGLUniformLocation | null }) {
    if (disposed) return;
    if (texture && ready) {
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (!uploaded) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, panorama ? gl.CLAMP_TO_EDGE : gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap ?? image!);
        bitmap?.close();
        bitmap = undefined;
        gl.generateMipmap(gl.TEXTURE_2D);
        uploaded = true;
      }
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.uniform1i(uniforms.sampler, uploaded ? slot : 0);
    gl.uniform1f(uniforms.available, uploaded ? 1 : 0);
  }

  function unbind() {
    if (!uploaded || disposed) return;
    gl.activeTexture(gl.TEXTURE0 + slot);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  function dispose(lost: boolean) {
    if (disposed) return;
    disposed = true;
    controller.abort();
    if (image) image.onload = null;
    bitmap?.close();
    bitmap = undefined;
    if (!lost && texture) gl.deleteTexture(texture);
  }
  return { bind, unbind, dispose };
}
