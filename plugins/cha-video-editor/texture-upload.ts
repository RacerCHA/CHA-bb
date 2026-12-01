/** WebGL pixel-store parameters belong to the canvas context and survive program/texture deletion. */
export function textureUpload(
  gl: WebGL2RenderingContext,
  source: "table" | "image",
) {
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, source === "image");
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(
    gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,
    source === "image" ? gl.BROWSER_DEFAULT_WEBGL : gl.NONE,
  );
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_IMAGES, 0);
}
