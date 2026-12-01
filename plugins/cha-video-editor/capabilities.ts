import {timebase,sequenceRates} from "./timebase.ts";
import { gradingContract } from "./inspector-context.ts";
import { titleDefaults } from "./title-style.ts";
import { parameters } from "./finishing.ts";
import { trimLimits, trimOperation } from "./precision.ts";
import type { Project } from "./model.ts";
import { fonts } from "./typography.ts";

export function capabilities(p: Project, id?: string) {
  const t = p.timeline;
  const selected = id ? t.clips.find((c) => c.id === id) : undefined;
  if (id && !selected) throw Error("Клип отсутствует в этой версии: " + id);
  const limits = selected
    ? Object.fromEntries(
        (["roll-in", "roll-out", "slip", "slide"] as const).map((tool) => {
          const op = trimOperation(
            tool === "roll-in" || tool === "roll-out" ? "roll" : tool,
            selected.id,
            tool === "roll-in" ? "in" : "out",
            0,
          );
          try {
            return [tool, trimLimits(t, p.media, op)];
          } catch (e) {
            return [
              tool,
              { reason: e instanceof Error ? e.message : String(e) },
            ];
          }
        }),
      )
    : undefined;
  return {
    workstation:{version:"0.6.0",selection:id??null,trackLocked:!!t.tracks.find(tr=>tr.id===selected?.track)?.locked,
      editAvailability:selected?(t.tracks.find(tr=>tr.id===selected.track)?.locked?"Дорожка заблокирована":null):"Выберите клип на таймлайне",
      revision:p.revision,lastEdit:p.lastEdit,precisionLimits:limits},
    creativeStudio:{version:"0.5.0",upstream:"05a28737dc8e12da3909219b81eda812c99a112e",registry:"cha_ve_production registry",director:"cha_ve_production",templatesBrandsCinemaSound:"cha_ve_library",motionSources:"cha_ve_motion",designGameReview:"cha_ve_studio",models:"cha_ve_library providers",units:{sourceRanges:"frames at sequence fps, [first,last)",speech:"seconds relative to source",motionKeys:"source frames from zero",designAnchors:"normalized coordinates in captured viewport"},revision:"Read project revision before each write. For operations with requestId preserve the same key and payload on retry."},
    mediaPool: {
      tool: "cha_ve_pool", relink: ["status", "previewRelink", "applyRelink"],
      subclip: "Native source-frame interval [first,last); source TC and rate remain attached to the subclip.",
    },
    workbench: {
      tool: "cha_ve_workbench", view: ["proxy", "original"], quality: ["low", "standard", "high"],
      cache: ["cache", "clearCache", "regenerate"], snapshots: ["snapshot", "compare", "restoreSnapshot"],
      archive: ["archive", "verifyArchive", "restoreArchive", "restoreFile"],
    },
    interchange: {
      tool: "cha_ve_interchange", formats: ["otio", "fcp7"], bundle: "Optional ZIP with all referenced pictures, audio, report, SHA-256 manifest and relocation helper.",
      conform: "cha_ve_conform", actions: ["preview", "previewFile", "apply", "report"],
    },
    compositing: { read: "cha_ve_composite", track: "cha_ve_motion_track", edit: ["composition", "motionTrack", "attributes"], point: "Normalized XY from top-left; tracking frame range is inclusive." },
    lookLibrary:{tool:"cha_ve_still",op:"look",actions:["save","apply","group","ungroup","drop","track","key"],keyClock:"source frames at sequence rate. Linear interpolation and hold outside keys. A null value removes a key.",targets:["strength","windowX","windowY","windowWidth","windowHeight","windowRotation","windowFeather"]},
    delivery:{tool:"cha_ve_deliver",presets:["web","hevc","master","alpha","audio"],ranges:["sequence","inout","marker","clip"],out:"exclusive frame",stems:["master","DX","MX","FX"],qc:"full decoded program; LUFS integrated, dBTP, frame count, channel and candidate interval timecodes"},
    revision: p.revision,
    sequences:{operations:["sequence","retime","take"], defaultId:"main", actions:["create","open","rename","nest","compound"],retime:{origin:"clip source offset at first mapped frame",points:"at=output frame (starting 0), source=absolute source frame at project fps; last at inclusive",audio:["preservePitch","varispeed","mute"],interpolation:["nearest","blend"]}},
    colorManagement:{edit:"colorManagement",working:"bt2020-pq",source:["auto","srgb","rec709","slog3cine","hlg","pq"],levels:["auto","full","video"],outputs:["sdr709","hlg","pq"],deliveryColorOutput:["sequence","sdr709","hlg","pq"],viewer:"8-bit SDR saved-program rendering, up to 960 pixels, 100 cd/m² display white",hdr:"PQ mastering D65 BT.2020, maxNits/minNits; optional declared maxCLL/maxFALL pair"},
    mixer:{tool:"cha_ve_mixer",edit:"mixer",buses:["DX","MX","FX","master"],audioMap:["stereo","left","right","mono"],automation:"track/bus fader keys at sequence frames, linearly interpolated in dB between nearest sample boundaries",sends:"post-fader stereo",duck:"DX sidechain reduces MX",meters:"LUFS-I, dBTP"},
    fps: t.fps,
    timebase:timebase(t), sequenceRates, clockTool:"cha_ve_timecode", audioHz:48000,
    mixedRate:"Video holds the source picture covering each sequence timestamp (CFR floor, VFR presentation timestamp). No speed change. Source trims use the sequence clock. Embedded source TC uses the native rate.",
    clip: id,
    trimLimits: limits,
    units: {
      timeline: "integer project frames, zero-based [start,end)",
      source: "integer frames at project fps",
      wordTimes: "source seconds",
      audioOffsetSamples:"signed source slip in 48000 Hz samples; positive reads later audio",
      gain: "dB",
      titleSize: "percent of sequence height",
      keyframe: "source frame; clip.source + local frame",
    },
    parameters,
    inspector: "cha_ve_inspector",
    grading: gradingContract,
    text: {
      fonts,
      defaults: titleDefaults,
      alignment: ["left", "center", "right"],
      size: [2, 25],
      color: "#RRGGBB",
      character: "Unicode code points from start of cue",
    },
    history:
      "One cha_ve_edit batch = one undo. Stale revision fails; read context and recalculate.",
    cameraOffsets: t.cameras ?? {},
    multicam: t.multicam ?? null,
    operations: {
      edit: [
        "add",
        "change",
        "remove",
        "split",
        "track",
        "addTrack",
        "marker",
        "removeMarker",
        "settings",
      ],
      subtitles:["subtitleTrack","subtitleImport","subtitleReplace","subtitleTrimOverlap","cha_ve_subtitles"],
      sourceTimeline:["sourceMarks","sequenceRange","sourcePatch","sourceEdit","rangeEdit","edgeTrim","groupEdit","cha_ve_source_map"],
      precision: ["roll", "slip", "slide", "link", "unlink"],
      transitions: ["transition", "removeTransition"],
      multicam: ["sync", "multicamStart", "multicamCut", "multicamRetime"],
      speech: ["speechEdit", "speechAssemble"],
      graphics: [
        "saveTextStyle",
        "applyTextStyle",
        "captionSplit",
        "captionMerge",
        "captionStyle",
        "captionInherit",
      ],
      look: [
        "grade",
        "importLut",
        "cameraLut",
        "inheritLut",
        "removeLut",
        "change.patch.lut",
        "change.patch.curves",
      ],
    },
    lutLibrary: t.luts?.map(({ id, name }) => ({ id, name })) ?? [],
    textStyles: t.textStyles ?? [],
    synchronization: {
      read: "cha_ve_audio_sync",
      apply: "sync",
      offset: "timeline - source, in project frames",
      confidence: "0..1",
    },
    export: ["mp4", "mov", "wav", "otio", "fcp7"],
    measurement: "cha_ve_measure",
    scopes: {
      stages: ["media", "node", "program"],
      range: ["video", "full"],
      bits: [8, 10, 12],
      point: "normalized x,y, top left",
      region: "normalized x,y,width,height",
      unit: "IRE, integer code values, fraction of samples clipped. Legacy RGB8 fields use normalized 0..255.",
      freeze: "cha_ve_reference",
      display:
        "scopeDisplay in cha_ve_edit: dock, layout, modes, unit, scale, pipeline, targets, zoom, skin, exposure",
      precision: {
        delivery8: "8-bit delivery, RGB24",
        master10: "10-bit master before encoding, RGB48LE readback",
        live: "8-bit browser proxy",
        scale: "8, 10 or 12-bit code axis, independent of sampling precision",
      },
    },
  };
}
