/** Display-referred SDR: sRGB transfer, Rec.709 primaries. Video uses limited-range Rec.709 YCbCr. */
export type SourceColor = {
  matrix: number;
  primaries: number;
  transfer: number;
  full: boolean;
};
export const rgbSource: SourceColor = {
  matrix: 0,
  primaries: 1,
  transfer: 13,
  full: true,
};
const matrices: Record<string, number> = {
  gbr: 0,
  rgb: 0,
  bt709: 1,
  fcc: 4,
  bt470bg: 5,
  smpte170m: 6,
  smpte240m: 7,
  bt2020nc: 9,
  bt2020c: 10,
};
const primaries: Record<string, number> = {
  bt709: 1,
  bt470m: 4,
  bt470bg: 5,
  smpte170m: 6,
  smpte240m: 7,
  film: 8,
  bt2020: 9,
  smpte428: 10,
  smpte431: 11,
  smpte432: 12,
  "jedec-p22": 22,
  ebu3213: 22,
};
const transfers: Record<string, number> = {
  bt709: 1,
  bt470m: 4,
  gamma22: 4,
  bt470bg: 5,
  gamma28: 5,
  smpte170m: 6,
  smpte240m: 7,
  linear: 8,
  "iec61966-2-4": 11,
  bt1361e: 12,
  "iec61966-2-1": 13,
  "bt2020-10": 14,
  "bt2020-12": 15,
  smpte2084: 16,
  smpte428: 17,
  "arib-std-b67": 18,
};
export function sourceColor(s: {
  pix_fmt?: string;
  height?: number;
  color_space?: string;
  color_primaries?: string;
  color_transfer?: string;
  color_range?: string;
}): SourceColor {
  const rgb = /^(?:gbr|rgb|bgr|argb|abgr|rgba|bgra|pal8|gray|ya\d|mono)/.test(
    s.pix_fmt ?? "",
  );
  return {
    matrix: rgb
      ? 0
      : (matrices[s.color_space ?? ""] ?? ((s.height ?? 0) > 576 ? 1 : 5)),
    primaries: primaries[s.color_primaries ?? ""] ?? 1,
    transfer: transfers[s.color_transfer ?? ""] ?? 13,
    full:
      s.color_range === "pc" ||
      (s.color_range !== "tv" && (rgb || /^yuvj/.test(s.pix_fmt ?? ""))),
  };
}
const rgbTags =
  "setparams=range=full:colorspace=gbr:color_primaries=bt709:color_trc=iec61966-2-1";
export const videoTags =
  "setparams=range=limited:colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1";
export const videoOutputArgs = [
  "-color_range",
  "tv",
  "-colorspace",
  "bt709",
  "-color_primaries",
  "bt709",
  "-color_trc",
  "iec61966-2-1",
];
export const h264Vui = [
  "-bsf:v",
  "h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1:video_full_range_flag=0",
];
export const movColor = "+faststart+write_colr";
export const proxyColorVersion = "sdr1";

export function normalizeSource(
  color: SourceColor,
  format: string,
  size = "iw:ih",
  rgb = false,
) {
  const args = [
    size,
    ...(color.matrix ? ["in_color_matrix=" + color.matrix] : []),
    "in_range=" + (color.full ? "pc" : "tv"),
    ...(rgb ? [] : ["out_color_matrix=bt709"]),
    "out_range=" + (rgb ? "pc" : "tv"),
  ];
  if (color.primaries !== 1 || color.transfer !== 13) {
    args.push(
      "in_primaries=" + color.primaries,
      "in_transfer=" + color.transfer,
      "out_primaries=bt709",
      "out_transfer=iec61966-2-1",
    );
  }
  // The old ICC payload describes input samples. Keeping it alongside the
  // normalized PNG sRGB chunk makes browser interpretation profile-dependent.
  return [
    "scale=" + args.join(":"),
    "format=" + format,
    rgb ? rgbTags : videoTags,
    "sidedata=mode=delete:type=ICC_PROFILE",
  ].join(",");
}

// Filters such as LUT and CSS-equivalent grading may leave planar RGB or YUV.
// swscale reads the normalized input tags and performs the actual RGB→YCbCr matrix here.
export function compositeColor(format: string) {
  return (
    "scale=out_color_matrix=bt709:out_range=tv,format=" +
    format +
    "," +
    videoTags
  );
}
