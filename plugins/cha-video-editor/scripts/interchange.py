"""Write and verify one CHA sequence with the official OpenTimelineIO adapters."""
import collections
import json
import math
import sys
import xml.etree.ElementTree as ET
from fractions import Fraction
from pathlib import Path
import opentimelineio as otio

schema = otio.schema
Time = otio.opentime.RationalTime
Range = otio.opentime.TimeRange


def write(plan, directory, fmt):
    t = plan["timeline"]
    clock = t.get("timebase") or {"num":int(t["fps"]),"den":1,"dropFrame":False,"startFrame":0}
    rate = Fraction(clock["num"],clock["den"])
    fps = float(rate)
    def boundary(frame):
        return math.floor(Fraction(frame*48000,1)/rate + Fraction(1,2))
    def xml_tc(clock):
        return {"displayformat":"DF" if clock["dropFrame"] else "NDF"}
    report = list(plan.get("extra",[]))
    def record(kind, item, state, detail, **data):
        report.append(dict(kind=kind, id=item, state=state, detail=detail, **data))
    def span(start, duration):
        return Range(Time(start, fps), Time(duration, fps))

    seq = schema.Timeline(name=t["name"], global_start_time=Time(clock["startFrame"], fps))
    seq.metadata["CHA"] = {"project": plan["id"], "revision": plan["revision"],
                           "width": t["width"], "height": t["height"], "timebase": clock, "audioSampleRate":48000}
    if fmt == "otio":
        seq.metadata["CHA"]["colorManagement"] = t.get("colorManagement")
        seq.metadata["CHA"]["mixer"] = t.get("mixer")
        seq.metadata["CHA"]["cameraLuts"] = t.get("cameraLuts", {})
        seq.metadata["CHA"]["lookupTables"] = t.get("luts", [])
        seq.metadata["CHA"]["cameraSync"] = t.get("cameras", {})
        seq.metadata["CHA"]["textStyles"] = t.get("textStyles", [])
        seq.metadata["CHA"]["multicam"] = t.get("multicam")
        seq.metadata["CHA"]["speechEdits"] = t.get("speechEdits", {})
        seq.metadata["CHA"]["tracks"] = t["tracks"]
        seq.metadata["CHA"]["lookGroups"] = t.get("lookGroups",[])
        seq.metadata["CHA"]["looks"] = t.get("looks",[])
    seq.metadata["fcp_xml"] = {"media": {"video": {"format": {"samplecharacteristics": {
        "width": str(t["width"]), "height": str(t["height"]), "pixelaspectratio": "square",
        "rate": {"timebase": str(round(fps)), "ntsc": "TRUE" if clock["den"]==1001 else "FALSE"}}}}}}
    seq.metadata["fcp_xml"]["timecode"]=xml_tc(clock)
    native = "metadata" if fmt == "otio" else "omitted"
    if fmt == "otio":
        record("sequenceSize",plan["id"],"metadata","Resolve Studio 20 использует размер принимающего проекта. Задайте размер кадра до импорта OTIO",width=t["width"],height=t["height"])
        if clock["dropFrame"]:
            record("sequenceTimecode",plan["id"],"metadata","Resolve Studio 20 принимает физический стартовый кадр, но показывает NDF. Для точного отображения Drop Frame используйте FCP7 XML",timebase=clock)
    elif min(t["width"],t["height"])<256:
        multiple=math.ceil(256/min(t["width"],t["height"]))
        record("sequenceSize",plan["id"],"metadata","Resolve Studio 20 ограничивает размер стороны минимумом 256 пикселей. После импорта задайте размер с сохранением пропорций",width=t["width"],height=t["height"],suggestedWidth=t["width"]*multiple,suggestedHeight=t["height"]*multiple)
    if t.get("multicam"):
        group = t["multicam"]
        record("multicam", group["videoTrack"], "flattened", "Мультикам передан видеосклейками и отдельным мастер-звуком",
               master=group["master"], masterTrack=group["audioTrack"], angles=list(t.get("cameras", {})))
    for asset_id, edit in t.get("speechEdits", {}).items():
        for phrase in edit.get("phrases", []):
            record("speech", phrase["id"], native, "Привязка реплики к словам расшифровки", media=asset_id,
                   first=phrase["first"], last=phrase["last"], sourceIn=phrase["source"], duration=phrase["duration"])
    for style in t.get("textStyles", []):
        record("textStyle", style["id"], native, "Именованный стиль · " + style["name"])
    for tr in t["tracks"]:
        if tr.get("captionStyle"):
            record("captionStyle",tr["id"],native,"Общий стиль дорожки субтитров")
    for m in t["markers"]:
        start = m["frame"]
        end = m.get("end", start)
        seq.tracks.markers.append(schema.Marker(name=m["label"], marked_range=span(start, end - start),
                                                metadata={"CHA": {"id": m["id"]}}))
        record("marker", m["id"], "transferred", m["label"], frame=start, end=end)
    assets = {m["id"]: m for m in plan["media"]}
    transitions = t.get("transitions", [])
    next_transitions = collections.defaultdict(list)
    for transition in transitions:
        if transition.get("right"):
            next_transitions[transition["right"]].append(transition)
    translated = set()
    source_clocks = {}
    expected = collections.defaultdict(list)
    defaults = dict(fadeIn=0, fadeOut=0, gain=0, brightness=0, contrast=1, saturation=1, opacity=1,
                    zoom=1, zoomX=1, zoomY=1, rotation=0, anchorX=0, anchorY=0, flipX=False, flipY=False,
                    cropLeft=0, cropRight=0, cropTop=0, cropBottom=0, translateX=0, translateY=0, panX=0, panY=0, fit="contain")
    def lane(tr, clips, audio_copy=False):
        kind = schema.TrackKind.Audio if audio_copy or tr["kind"] == "audio" else schema.TrackKind.Video
        name = tr["name"] + (" · звук камеры" if audio_copy else "")
        track = schema.Track(name=name, kind=kind)
        track.enabled = not tr["muted"]
        track.metadata["CHA"] = {"id": tr["id"], "locked": tr["locked"]}
        track.metadata["fcp_xml"] = {"enabled": "FALSE" if tr["muted"] else "TRUE", "name":name}
        seq.tracks.append(track)
        order = len(expected[kind])
        expected[kind].append([])
        record("track", tr["id"], "transferred", name, kindOrder=order, stream=kind, muted=tr["muted"])
        if tr["locked"]:
            record("lock", tr["id"], "metadata" if fmt=="otio" else "omitted", "Блокировка редактора")
        cursor = 0
        for c in clips:
            cid = c["id"]
            start = c["start"]
            duration = c["duration"]
            if start > cursor:
                track.append(schema.Gap(source_range=span(0, start - cursor)))
                record("gap", tr["id"], "transferred", "Промежуток", start=cursor, duration=start-cursor, stream=kind)
            m = assets.get(c["media"])
            title = not m
            path = plan["titles"][cid] if title else plan["references"][m["id"]]
            source = 0 if title else c["source"]
            total = max(source + duration, math.ceil(fps * m["seconds"]-1e-7) if m else duration)
            url = Path(path).as_uri()
            source_clock = (m or {}).get("sourceTimebase") or {**clock,"startFrame":0,"dropFrame":False}
            source_clocks[url] = (source_clock, (m or {}).get("reel"))
            source_rate = Fraction(source_clock["num"],source_clock["den"])
            origin = Time(source_clock["startFrame"],float(source_rate))
            if fmt == "otio":
                # Source trims preserve their exact phase even when an edit falls inside a native frame.
                first = origin + Time(source,float(rate)).rescaled_to(float(source_rate))
                if kind == schema.TrackKind.Audio:
                    first = Time(origin.rescaled_to(48000).value + boundary(source) + c.get("audioOffsetSamples",0),48000)
                available = Range(origin,Time((m or {}).get("nativeFrames") or float(total*source_rate/rate),float(source_rate)))
            else:
                # FCP7 clipitem bounds are integers at its edit rate.
                first = Time(source,fps)
                available = span(0,total)
                if kind==schema.TrackKind.Audio and c.get("audioOffsetSamples"):
                    record("sourceClock",cid,"omitted","XML7 передаёт позиции в кадрах; сэмпловая фаза доступна в OTIO",
                           sourceTimebase=source_clock,audioOffsetSamples=c.get("audioOffsetSamples",0))
            reference = schema.ExternalReference(target_url=url, available_range=available)
            reference.metadata["CHA"]={"reel":(m or {}).get("reel",""),"sourceTimebase":source_clock,"audioSampleRate":(m or {}).get("audioSampleRate")}

            clip = schema.Clip(name=c["text"][:72] if title else m["name"],
                               media_reference=reference, source_range=Range(first, Time(duration,fps)))
            # The FCP adapter hashes clip objects to create backreferences. Each
            # placement must be distinct, even when source ranges are identical.
            clip.metadata["CHA_placement"] = {"clip":cid, "track":tr["id"], "stream":kind, "start":start}
            if tr["muted"] or (kind == schema.TrackKind.Audio and c.get("gain") == -60 and not (c.get("curves") or {}).get("gain")):
                clip.enabled = False
                clip.metadata["fcp_xml"] = {"enabled":"FALSE"}
            if fmt == "otio":
                clip.metadata["CHA"] = c
            if m and "lut" not in c and (t.get("cameraLuts") or {}).get(m["id"]) and fmt == "otio":
                clip.metadata["CHA"]["cameraLut"] = t["cameraLuts"][m["id"]]
            for transition in next_transitions[cid]:
                if fmt != "otio" or audio_copy:
                    continue
                if transition["kind"] in ("dissolve", "audioCrossfade") and transition.get("left"):
                    d = transition["duration"]
                    before = {"start":0,"center":d//2,"end":d}[transition["alignment"]]
                    track.append(schema.Transition(name=transition["kind"], transition_type=schema.TransitionTypes.SMPTE_Dissolve,
                                                   in_offset=Time(before,fps), out_offset=Time(d-before,fps),
                                                   metadata={"CHA":transition}))
                    translated.add(transition["id"])
            track.append(clip)
            record("clip", cid, "transferred", clip.name, start=start, duration=duration,
                   sourceIn=source, sourceOut=source+duration, original=path, stream=kind)
            if not audio_copy:
                if title:
                    record("title", cid, "baked", "Текст и оформление начала клипа запечены в прозрачном PNG. Анимация передаётся отдельно в отчёте.")
                effects = [k for k,v in defaults.items() if c.get(k,v)!=v and not (title and k in ("panX","panY"))]
                for k in ("curves","lut","linkGroup","gradeGraph"):
                    if c.get(k):
                        effects.append(k)
                if m and "lut" not in c and (t.get("cameraLuts") or {}).get(m["id"]):
                    effects.append("cameraLut")
                if m and kind == schema.TrackKind.Video and m.get("height") and abs(m["width"]/m["height"] - t["width"]/t["height"]) > 0.001:
                    record("framing",cid,native,"Кадрирование исходника другого формата; проверьте масштаб в принимающем редакторе",fit=c.get("fit","contain"))
                if effects:
                    record("parameters",cid,"metadata" if fmt=="otio" else "omitted",
                           "Параметры CHA без эквивалента в принимающем редакторе", parameters=effects, values={k:c.get(k) for k in effects if k not in ("curves","cameraLut")},
                           curves={k:len(v) for k,v in (c.get("curves") or {}).items()},
                           cameraLut=t.get("cameraLuts",{}).get(c.get("media")) if m else None)
            expected[kind][order].append((start,duration,round(first.to_seconds()*48000,5),url))
            cursor = start + duration

    pending_audio = []
    for tr in t["tracks"]:
        clips = sorted((c for c in t["clips"] if c["track"] == tr["id"]), key=lambda c:c["start"])
        if fmt == "fcp7" and tr["kind"] == "audio":
            pending_audio.append((tr, clips, False))
        else:
            lane(tr, clips)
        if tr["kind"]=="video":
            sound = [c for c in clips if (assets.get(c.get("media")) or {}).get("hasAudio",False) and not c.get("audioMuted",False) and (c.get("gain",0)>-60 or (c.get("curves") or {}).get("gain"))]
            if sound:
                if fmt == "fcp7":
                    pending_audio.append((tr,sound,True))
                else:
                    lane(tr,sound,True)
    # The adapter emits video before audio in XML. Match that traversal when
    # assigning file IDs so a file definition precedes its first reference.
    for tr, clips, copied in pending_audio:
        lane(tr,clips,copied)
    for tr in transitions:
        record("transition", tr["id"], "transferred" if tr["id"] in translated else "omitted",
               tr["kind"], duration=tr["duration"], alignment=tr["alignment"], left=tr.get("left"), right=tr.get("right"))
    adapter = "otio_json" if fmt == "otio" else "fcp_xml"
    output = directory / ("timeline.otio" if fmt == "otio" else "timeline.xml")
    otio.adapters.write_to_file(seq, str(output), adapter_name=adapter)
    if fmt == "fcp7":
        # Resolve expects a sequence document and the camera file's actual record TC.
        # The FCP adapter otherwise emits a project wrapper and a zero source clock.
        sequence = ET.parse(output).find(".//sequence")
        root = ET.Element("xmeml", {"version": "5"})
        root.append(sequence)
        for file in sequence.iter("file"):
            facts = source_clocks.get(file.findtext("pathurl"))
            if not facts:
                continue
            base,reel = facts
            r = Fraction(base["num"],base["den"])
            tc = file.find("timecode")
            if tc is None:
                tc = ET.SubElement(file,"timecode")
            tc.clear()
            ET.SubElement(tc,"string").text = Time(base["startFrame"],float(r)).to_timecode(float(r), base["dropFrame"])
            ET.SubElement(tc,"displayformat").text = "DF" if base["dropFrame"] else "NDF"
            file_rate = ET.SubElement(tc,"rate")
            ET.SubElement(file_rate,"timebase").text = str(round(float(r)))
            ET.SubElement(file_rate,"ntsc").text = "TRUE" if r.denominator == 1001 else "FALSE"
            if reel:
                ET.SubElement(ET.SubElement(tc,"reel"),"name").text = reel
        output.write_bytes(b'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n' + ET.tostring(root,encoding="utf-8"))
    back = otio.adapters.read_from_file(str(output), adapter_name=adapter)
    # FCP7 groups video and audio tracks. Compare relative order inside each group.
    for kind, lanes in expected.items():
        tracks = [tr for tr in back.tracks if tr.kind==kind]
        if len(tracks)!=len(lanes):
            raise ValueError("Число дорожек изменилось при чтении " + adapter)
        for tr, rows in zip(tracks,lanes):
            check = []
            for item in tr:
                if isinstance(item, schema.Clip):
                    check.append((round(tr.range_of_child(item).start_time.rescaled_to(fps).value),
                                  round(item.source_range.duration.rescaled_to(fps).value),
                                  round((item.source_range.start_time.to_seconds()-(item.media_reference.available_range.start_time.to_seconds() if fmt=="fcp7" else 0))*48000,5),
                                  item.media_reference.target_url))
            if check != rows:
                raise ValueError("Ошибка сверки склеек/оригиналов " + str((check,rows))[:1000])
    markers = [(m.name, round(m.marked_range.start_time.rescaled_to(fps).value),
                round(m.marked_range.end_time_exclusive().rescaled_to(fps).value)) for m in back.tracks.markers]
    if markers != [(m["label"], m["frame"], m.get("end", m["frame"])) for m in t["markers"]]:
        raise ValueError("Ошибка сверки маркеров " + adapter)
    if not math.isclose(back.global_start_time.rate,fps,rel_tol=1e-8) or back.global_start_time.value!=clock["startFrame"]:
        raise ValueError("Ошибка сверки частоты кадров")
    return {"revision":plan["revision"], "format":fmt, "adapter":adapter, "opentimelineio":otio.__version__,
            "file":str(output), "roundTrip":True, "fps":fps, "timebase":clock, "entries":report}

if __name__ == "__main__":
    directory = Path(sys.argv[1])
    with (directory/"plan.json").open() as handle:
        plan = json.load(handle)
    result = write(plan,directory,sys.argv[2])
    (directory/"report.json").write_text(json.dumps(result,ensure_ascii=False,indent=2))
