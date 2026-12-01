"""Read structure only. The adapter never opens the media URLs named by the edit."""
import json
import sys
from pathlib import Path
import opentimelineio as otio

def plain(v):
    if hasattr(v, "keys"):
        return {str(k): plain(v[k]) for k in v.keys()}
    if hasattr(v, "__iter__") and not isinstance(v, (str, bytes)):
        return [plain(i) for i in v]
    return v

def enabled(item):
    # fcp_xml exposes clipitem/track enabled as adapter metadata, not Item.enabled.
    xml = item.metadata.get("fcp_xml", {})
    return item.enabled and str(xml.get("enabled", "TRUE")).strip().upper() not in ("FALSE", "0")

def parse(filename, fmt):
    seq=otio.adapters.read_from_file(filename,adapter_name="fcp_xml" if fmt=="fcp7" else "otio_json")
    if not isinstance(seq,otio.schema.Timeline):
        raise ValueError("Файл должен содержать одну секвенцию")
    origin=seq.global_start_time
    rate=origin.rate if origin else seq.duration().rate
    meta=plain(seq.metadata)
    cha=meta.get("CHA",{})
    fmtmeta=meta.get("fcp_xml",{}).get("media",{}).get("video",{}).get("format",{}).get("samplecharacteristics",{})
    frames=lambda t: round(t.rescaled_to(rate).value)
    doc={"name":seq.name or "Conform","width":int(cha.get("width",fmtmeta.get("width",1920))),"height":int(cha.get("height",fmtmeta.get("height",1080))),
         "rate":rate,"origin":frames(origin) if origin else 0,"df":cha.get("timebase",{}).get("dropFrame",str(meta.get("fcp_xml",{}).get("timecode",{}).get("displayformat","")).upper()=="DF"),
         "tracks":[],"clips":[],"markers":[],"report":[]}
    if not (cha.get("width") and cha.get("height")) and not (fmtmeta.get("width") and fmtmeta.get("height")):
        doc["report"].append(dict(id="sequence",kind="sequenceSize",state="metadata",detail="Файл не сообщает размер секвенции. CHA создала кадр 1920×1080; проверьте перед рендером"))
    if fmt=="otio" and "dropFrame" not in cha.get("timebase",{}) and abs(rate-round(rate))>0.0001:
        doc["report"].append(dict(id="sequence",kind="sequenceTimecode",state="metadata",detail="В OTIO передан физический старт, режим DF/NDF не задан. CHA использует NDF"))
    for i,tr in enumerate(seq.tracks):
        tid="tr"+str(i)
        if not isinstance(tr,otio.schema.Track):
            doc["report"].append(dict(id=tid,kind="track",state="omitted",detail="Вложенный Stack")); continue
        doc["tracks"].append(dict(id=tid,name=tr.name or tid,kind="audio" if tr.kind==otio.schema.TrackKind.Audio else "video",muted=not enabled(tr),locked=False))
        for j,el in enumerate(tr):
            cid=tid+"-"+str(j)
            if isinstance(el,otio.schema.Gap): continue
            if isinstance(el,otio.schema.Transition):
                doc["report"].append(dict(id=cid,kind="transition",state="omitted",detail=el.transition_type or el.name or "Transition")); continue
            if not isinstance(el,otio.schema.Clip):
                doc["report"].append(dict(id=cid,kind="item",state="omitted",detail=el.schema_name()));continue
            mr=el.media_reference
            target=getattr(mr,"target_url","")
            available=getattr(mr,"available_range",None)
            src=el.source_range or available
            if src is None:
                doc["report"].append(dict(id=cid,kind="clip",state="omitted",detail="Нет исходного диапазона"));continue
            meta=plain(mr.metadata) if mr else {}
            cm=plain(el.metadata)
            reel=meta.get("fcp_xml",{}).get("timecode",{}).get("reel",{}).get("name","") or meta.get("CHA",{}).get("reel","")
            origin=available.start_time if available else None
            cut=dict(id=cid,track=tid,name=el.name or cid,path=target,reel=reel,originSeconds=origin.to_seconds() if origin else None,
                     source=frames(src.start_time)- (frames(origin) if origin else 0), start=frames(tr.range_of_child(el).start_time),
                     duration=frames(src.duration),muted=not enabled(el),chaMedia=cm.get("CHA",{}).get("media"),baked=bool(cm.get("CHA",{}).get("text") or "/Graphics/" in target))
            doc["clips"].append(cut)
            for e in el.effects:
                doc["report"].append(dict(id=cid,kind="effect",state="omitted",detail=e.effect_name or e.name or e.schema_name()))
            extra=cm.get("CHA",{})
            if any(extra.get(k) for k in ("gradeGraph","curves","lut","retime","transition","textStyle")):
                doc["report"].append(dict(id=cid,kind="processing",state="omitted",detail="Только монтажная геометрия; эффекты исходного приложения сохранены в исходном файле обмена"))
            for mk in el.markers:
                first = cut["start"] + frames(mk.marked_range.start_time) - frames(src.start_time)
                last = first + frames(mk.marked_range.duration)
                cut_end = cut["start"] + cut["duration"]
                if first >= cut_end or (last <= cut["start"] and first < cut["start"]):
                    continue
                first, last = max(first, cut["start"]), min(last, cut_end)
                doc["markers"].append(dict(name=mk.name or "Маркер клипа", frame=first, duration=last-first))
    for mk in seq.tracks.markers:
        doc["markers"].append(dict(name=mk.name or "Маркер", frame=frames(mk.marked_range.start_time),
                                   duration=frames(mk.marked_range.duration)))
    return doc
if __name__=="__main__":
    Path(sys.argv[3]).write_text(json.dumps(parse(sys.argv[1],sys.argv[2]),ensure_ascii=False))
