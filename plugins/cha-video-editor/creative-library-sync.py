"""Build a read-only catalogue from the pinned OpenMotion checkout. No network or package execution."""
import argparse, hashlib, json, gzip, re, zlib
from pathlib import Path

REV = "05a28737dc8e12da3909219b81eda812c99a112e"
URL = "https://github.com/nexu-io/openmotion/blob/" + REV + "/"
parser = argparse.ArgumentParser()
parser.add_argument("source", type=Path)
args = parser.parse_args()
src = args.source.resolve()
dest = Path(__file__).resolve().parent / "assets/openmotion-library"
dest.mkdir(parents=True, exist_ok=True)
def doc(f): return json.loads((src/f).read_text())
def sha(b): return hashlib.sha256(b).hexdigest()
def rel(f): return str(f.relative_to(src))
def files(base): return sorted(f for f in (src/base).rglob("*") if f.is_file() and not f.is_symlink())
def label(id): return id.replace("-"," ").strip()
def basename(f): return f.lower().split("/")[-1]
def is_notice(f): return any(w in basename(f) for w in ("license","licence","notice","credit","attribut","copying","ofl.txt","sources.md"))
locations={};packed={};records=[];external={}
RAW="https://raw.githubusercontent.com/nexu-io/openmotion/"+REV+"/"
def rights(path):
 key=str(path);fn=Path(key).name.lower();low=key.lower()
 if re.fullmatch(r"(?:gsap(?:-core)?|tween(?:max|lite)|timeline(?:max|lite))(?:[.-][0-9.]+)?(?:\.min)?\.(?:m?js|cjs)",fn):
  return ("runtime","Jack Doyle · GreenSock / Webflow","GSAP Standard No Charge License","https://gsap.com/community/standard-license/")
 if (low.startswith("template-library/openmotion-welcome/") and (fn in {"sky.webp","horizon.webp","soundtrack.m4a","poster.jpg"})) or low.startswith("template-library/filmstrips/openmotion-welcome/"):
  return ("reference","OpenDesign · official reference film, 2026-10-16","Reference film and music retain separate rights; no independent clearance is represented","https://x.com/OpenDesignHQ/status/2111023212129829086")
 if low.startswith("template-library/product-promo/assets/figma-") or low=="template-library/product-promo/poster.jpg" or low.startswith("template-library/filmstrips/product-promo/"):
  return ("reference","Figma · visual identity / HeyGen HyperFrames example","Brand reference; no separate trademark/artwork grant",URL+"template-library/NOTICE.md")
 if fn in ("hyperframes-logo-dark.svg","openmotion-logo.svg","loading-mark.svg","brand-mark.svg"):
  return ("reference","HeyGen / HyperFrames" if fn.startswith("hyperframes") else "OpenMotion / OpenDesign","Brand identity; separate permission from the mark owner",URL+("library/skills/openmotion-design-remix/NOTICE.md" if fn.startswith("hyperframes") else "packages/design-system/brand/BRANDKIT.md"))
 if low.endswith(("/map-nyc-paris.png","/sfx-mix.wav","/ferndale_studio_01_1k.hdr")):
  return ("reference","Original asset owners · provided in HeyGen HyperFrames showcase; individual creator unlisted","No separate media redistribution grant recorded in this checkout",URL+"library/components/showcase/NOTICE.md")
 if low.startswith("studio/src/motion/voice-previews/byteplus/") and not is_notice(key):
  return ("reference","BytePlus / Volcano Engine","Service voice sample; linked under the supplied notice",URL+"studio/src/motion/voice-previews/byteplus/NOTICE.md")
 return None
def dependency(key):
 key=str(key); rule=rights(key);p=src/key
 if not rule or not p.is_file():return None
 if key not in external:
  data=p.read_bytes();external[key]={"path":key,"kind":rule[0],"author":rule[1],"license":rule[2],"terms":rule[3],"url":RAW+key,"sha256":sha(data),"bytes":len(data)}
 return external[key]

data=(dest/"sources.bin").open("wb")
def store(f):
 path=src/f
 if not path.is_file() or path.is_symlink():return None
 key=str(f)
 if dependency(key):return None
 if key in locations:return key
 buf=path.read_bytes();h=sha(buf)
 if h not in packed and key.startswith("library/design/"):
  external = "../design-game-upstream/catalog/"+key.removeprefix("library/design/")
  if (dest/external).is_file() and sha((dest/external).read_bytes())==h:
   packed[h]=external
 if h not in packed:
  zipped=zlib.compress(buf,9);packed[h]=[data.tell(),len(zipped),len(buf)];data.write(zipped)
 locations[key]=h
 return key
def remote_policy(name):
 if re.search(r"(?:^|/)(?:gsap(?:-core)?|tween(?:max|lite)|timeline(?:max|lite))(?:[.-][0-9.]+)?(?:\.min)?\.(?:m?js|cjs)$",name,re.I):return "runtime"
 if re.search(r"\.(?:avif|webp|png|jpe?g|m4a|wav|mp3|mp4|mov|webm|ogg|gif|hdr)$|(?:^|[/_.-])(?:original-soundtrack|reference-audio|source-video|brand-mark|hyperframes-logo|figma-logo|openmotion-logo)(?:[./_-]|$)",name,re.I):return "reference"
 return ""
def add(group,id,title,desc,mode,source,*,paths=(),version=REV,tags=(),licenses=("LICENSE",),**details):
 groupId=group+":"+id
 sources=list(paths);extra=details.pop("externalPaths",[]);refs=[v for f in [*sources,*extra] if (v:=dependency(f))]+details.pop("sharedExternal",[]);paths=sources
 records.append({"id":groupId,"group":group,"name":title,"description":str(desc)[:2400],"mode":mode,"version":version,"origin":URL+str(source),"tags":list(dict.fromkeys(str(x) for x in tags if x)),"external":refs,"files":[p for p in dict.fromkeys(store(str(f)) for f in paths) if p],"notices":[p for p in dict.fromkeys(store(str(f)) for f in licenses) if p],**details})
text_ext={".html",".htm",".md",".txt",".json",".js",".mjs",".ts",".tsx",".css",".svg",".yml",".yaml",".frag",".vert"}
# Canonical source is included. Third-party reference imagery from the gallery is linked to its owner.
c=doc("library/templates/catalog/catalog.json")
for id in c["templateIds"]:
 folder="library/templates/catalog/"+id; f=folder+"/template.json";v=doc(f);e=v["entry"];loc=v["locales"].get("ru",{}).get("original") or v["locales"].get("en",{}).get("original") or e["original"]
 fs=files(folder);entry=folder+"/source/index.html";edit=(src/entry).is_file()
 ps=[rel(x) for x in fs if x.suffix.lower() in text_ext and x.name!="template.json" and "/source/assets/" not in str(x)]
 for resource in e.get("files",[]):
  name=resource["path"];rule=remote_policy(name);url=resource.get("url");h=resource.get("sha256")
  if rule and url and h:
   key=folder+"/published/"+name
   external[key]={"path":key,"kind":rule,"author":"Jack Doyle · GreenSock / Webflow" if rule=="runtime" else str(e.get("original",{}).get("author") or e.get("brand") or "Original media owner, see publisher"),"license":"GSAP Standard No Charge License" if rule=="runtime" else "Published reference; no separate media redistribution grant documented","terms":"https://gsap.com/community/standard-license/" if rule=="runtime" else URL+f,"url":url,"sha256":h,"bytes":resource.get("bytes")}
 tags=[e.get("brand"),*e.get("industries",[]),loc.get("promotionalUseCases"),loc.get("visualPresentation"),*e.get("colors",[])]
 add("motion",id,loc.get("templateName") or e["original"].get("templateName") or id,loc.get("summary") or "", "editable-candidate" if edit else "recipe",f,paths=ps,version=c["publication"]["version"],tags=tags,licenses=["LICENSE","library/templates/catalog/README.md"],entry=entry if edit else None,guide=folder+"/source/motion.md",previewSource=folder+"/source/preview.html",reference=e.get("previewUrl"),posterUrl=e.get("coverUrl"),archive=v.get("sourceArchive"),remote=[{"path":r["path"],"url":r["url"],"size":r.get("bytes"),"sha256":r.get("sha256")} for r in e.get("files",[]) if r.get("url")],width=e.get("width"),height=e.get("height"))
cc=doc("library/components/registry/catalog.json")
for it in cc["items"]:
 id=it["name"];f="library/components/registry/blocks/"+id+".html";has=(src/f).exists()
 kind={"hyperframes:block":"blocks","hyperframes:component":"components","hyperframes:example":"examples"}.get(it["type"],"blocks")
 base="https://raw.githubusercontent.com/heygen-com/hyperframes/"+cc["revision"]+"/registry/"+kind+"/"+id+"/"
 add("component",id,it.get("title",id),it.get("description",""),"editable" if has else "remote-source","library/components/registry/catalog.json",paths=[f] if has else [],entry=f if has else None,version=cc["revision"],tags=it.get("tags",[]),author=it.get("author"),remote=[{"path":v["path"],"url":v.get("url",base+v["path"]),"type":v.get("type","")} for v in it.get("files",[])],licenses=["library/components/registry/LICENSE","library/components/registry/README.md"])
for typ,key,group in [("templates","templates","design-template"),("systems","systems","design-system"),("skills","skills","design-skill")]:
 f="library/design/"+typ+"/catalog.json"
 for item in doc(f)[key]:
  id=item["id"];folder="library/design/"+typ+"/"+id;fs=files(folder)
  ps=[rel(x) for x in fs if x.suffix.lower() in text_ext or is_notice(rel(x))]
  entry=folder+"/"+(item.get("entry") or ("SKILL.md" if typ=="skills" else "DESIGN.md"))
  add(group,id,item.get("title",id),item.get("description",""),"design-source" if typ=="templates" and (src/entry).is_file() else "recipe",f,paths=ps,entry=entry if (src/entry).is_file() else None,tags=[item.get("category"),item.get("scenario"),*item.get("tags",[])],colors=item.get("swatches"),licenseName=item.get("license"),version="07258801b9e4ae80553816bb1606af7aa9a63dff",licenses=["library/design/NOTICE.md","library/design/LICENSE-open-design",*[rel(x) for x in fs if is_notice(rel(x))]])
brands=doc("library/brand-kits/catalog.json")
for b in brands["entries"]:
 folder="library/brand-kits/sources/"+b["id"];paths=[rel(x) for x in files(folder)]
 add("brand",b["id"],b["name"],b["description"],"brand",folder+"/DESIGN.md",paths=paths,guide=folder+"/DESIGN.md",version=brands["revision"],tags=[b["category"],*b["tags"]],colors=[b["sample"]["style"][k] for k in ("background","foreground","primary","surface")],brand=b["sample"],reference=b["sourceUrl"],licenses=["library/brand-kits/NOTICE.md","library/brand-kits/OPENDESIGN-LICENSE.txt","library/brand-kits/THIRD-PARTY-NOTICES.txt"])
previewLocks={Path(f["path"]).name:f for f in doc("repository-media.json")["files"] if f["path"].startswith("studio/src/motion/skill-covers/")}
for root,group in [("skills","core-skill"),("library/skills","skill")]:
 for skill in sorted((src/root).glob("*/SKILL.md")):
  id=skill.parent.name;body=skill.read_text();detail=re.search(r'^description:\s*(.*?)(?:\n\w|\n---)',body,re.M|re.S)
  stem=id.removeprefix("openmotion-");cover=previewLocks.get(stem+".webp",{});movie=next((previewLocks.get(stem+ext) for ext in [".mp4",".webm",".gif"] if stem+ext in previewLocks),{});local="studio/src/motion/scene-art/"+stem+".webp"
  add(group,id,label(id),detail.group(1).strip()[:600] if detail else "OpenMotion skill","recipe",rel(skill),paths=[rel(x) for x in files(rel(skill.parent)) if x.suffix.lower() in text_ext or is_notice(rel(x))],guide=rel(skill),poster=store(local),posterUrl=cover.get("url"),reference=movie.get("url"),tags=["skill","рецепт"],licenses=["LICENSE","studio/skill-cover-attribution.md","studio/src/motion/scene-art/SOURCES.md",*[rel(x) for x in files(rel(skill.parent)) if is_notice(rel(x))]])
for root,group in [("template-library","builtin"),("library/components/showcase","showcase"),("examples","example"),("examples/brand-studies","example-brand")]:
 for html in sorted((src/root).glob("*/index.html")):
  id=html.parent.name;fs=files(rel(html.parent));allowed= root in ("template-library","library/components/showcase")
  ps=[rel(x) for x in fs if x.suffix.lower() in text_ext or is_notice(rel(x)) or (allowed and x.suffix.lower() not in [".mp4",".webm"])]
  strip=[v for v in doc("template-library/filmstrips/manifest.json")["entries"].values() if v["templateId"]==id]
  strips=["template-library/filmstrips/"+v["file"] for v in strip];strip=[dict(v,file=key) for v in strip if (key:=store("template-library/filmstrips/"+v["file"]))]
  shared={};shared_external=[]
  if id=="openmotion-welcome":
   mappings=re.findall(r"\['([^']+)', '([^']+)'\]",(src/"template-library.ts").read_text().split("export const builtinTemplates")[0])
   shared={dst:store(srcname) for srcname,dst in mappings if not rights(srcname)}
   ps.extend(shared.values())
   shared_external=[dict(r,path=dst) for srcname,dst in mappings if (r:=dependency(srcname))]
  if group=="builtin" and not any(r["kind"]=="runtime" for r in (dependency(p) for p in ps) if r):
   shared_external.append(dict(dependency("library/skills/openmotion-design-remix/vendor/gsap-3.14.2/dist/gsap.min.js"),path="assets/gsap.min.js"))
  add(group,id,label(id),"Редактируемый HTML-проект OpenMotion","editable",rel(html),paths=ps,shared=shared,sharedExternal=shared_external,entry=rel(html),externalPaths=strips,filmstrips=strip,poster=store(rel(html.parent/"poster.jpg")) if allowed else None,licenses=["LICENSE",root+"/NOTICE.md",root+"/LICENSE",*[rel(x) for x in fs if is_notice(rel(x))]])
for font in doc("skills/openmotion-production/fonts/catalog.json")["fonts"]:
 add("font",font["id"],font["family"],"Шрифт с зафиксированной контрольной суммой и лицензией","remote-font","skills/openmotion-production/fonts/catalog.json",version=font["source"]["commit"],remote=font["files"],fontLicense=font["license"],tags=["font","шрифт",*font.get("tags",[])],licenseName=font["license"]["spdx"])
for group,folder in [("design-craft","library/design/craft"),("design-route","library/design/scenarios")]:
 for f in sorted((src/folder).glob("*.md")):
  if f.name=="README.md": continue
  add(group,f.stem,label(f.stem),f.read_text().split('\n')[0],"recipe" if f.stem!="FUTURE_SECTIONS" else "reference",rel(f),paths=[rel(f)],guide=rel(f),licenses=["library/design/NOTICE.md","library/design/LICENSE-open-design"])
for id in ["top-100-brands","ai-technology","black-friday","builtin","ads","short-form","purposes","industries"]:
 add("collection",id,label(id),"Группа каталога OpenMotion","collection","studio/src/motion/templateCollections.ts",tags=[id],paths=["studio/src/motion/templateCollections.ts"])
for group,folder in [("example","library/components/title-reveal"),("example","library/brandkits/openmotion"),("example","library/design-systems/ink-water"),("example","library/templates/presenter-tech")]:
 ps=[rel(f) for f in files(folder) if f.suffix.lower() in text_ext]
 add(group,Path(folder).name,label(Path(folder).name),"Образец с источником и документацией","recipe",folder,paths=ps,guide=next((f for f in ps if f.endswith(".md")),None))
recipe="packages/motion-package/examples/product-story";r=doc(recipe+"/motion-package.json");add("package",r["name"],r["name"],r["description"],"package",recipe+"/motion-package.json",paths=[rel(f) for f in files(recipe)],version=r["version"],tags=r["tags"],entry=recipe+"/motion-package.json",licenses=[recipe+"/LICENSE"])
f="studio/src/motion/soundPresets.ts";body=(src/f).read_text()
for m in re.finditer(r"""export const (SOUND_\w+):[^=]+?= \[(.*?)\n\];""",body,re.S):
 for segment in re.findall(r'\{([^{}]+)\}',m[2]):
  fields=dict(re.findall(r"""(\w+):\s*'([^']*)'""",segment));id=fields.get("id");
  if id:add("sound",id,fields.get("title",fields.get("label",label(id))),fields.get("prompt",fields.get("phrase",fields.get("text",""))),"preset",f,tags=[m[1]],paths=[f])
f="studio/src/motion/cinemaTemplates.ts"
for segment in re.split(r"\}, \{\s*\n  id:",(src/f).read_text().split("CinemaTemplate[] = [{")[1].split("];")[0]):
 id=re.search(r"'([^']+)'",segment)[1]; title=re.search(r"en:\s*\{\s*title: '([^']+)'",segment); prompt=re.search(r"prompt: '([^']+)'",segment)
 add("cinema",id,title[1] if title else label(id),prompt[1] if prompt else "Профиль видео OpenMotion, параметры провайдера проверяются в BB","preset",f,paths=[f],tags=["cinema"],licenses=["LICENSE","studio/src/motion/scene-art/SOURCES.md"])
for f in sorted((src/"studio/src/motion/voice-previews").glob("*/*.m4a")):
 public=f.parent.name=="kokoro";add("voice",f.stem,label(f.stem),"Демонстрация голоса "+f.parent.name,"audition" if public else "reference",rel(f),paths=[rel(f)] if public else [],preview=rel(f) if public else None,externalPaths=[] if public else [rel(f)],licenses=[rel(f.parent/"NOTICE.md")])
for f in ['LICENSE','studio/skill-cover-attribution.md','studio/src/motion/scene-art/SOURCES.md','library/templates/catalog/README.md','library/brand-kits/NOTICE.md','library/design/NOTICE.md','docs/readme/ASSETS.md','mcp-ui/template-recommendations/NOTICE.md']:store(f)
# Some projects declare the Welcome mark as a runtime copy; record the canonical input bytes too.
for key in ["library/brand-kits/assets/gsap.min.js","packages/design-system/brand/loading-mark.svg"]:dependency(key)
(dest/"external-resources.json").write_text(json.dumps(list(external.values()),ensure_ascii=False,indent=2)+"\n")
data.close();index={"revision":REV,"publication":c["publication"],"items":records,"files":locations,"blobs":packed}
(dest/'index.json.gz').write_bytes(gzip.compress(json.dumps(index,ensure_ascii=False,separators=(',',':')).encode(),compresslevel=9,mtime=0))
(dest/'NOTICE.txt').write_text("OpenMotion "+REV+" — https://github.com/nexu-io/openmotion\nCatalogue texts retain upstream licenses and named authors. Every item enumerates notices readable via the source API and included in exported derivatives. External resources are registered in external-resources.json with creator, original URL, SHA-256 and terms. Runtime GSAP is supplied separately by the operator. Original Welcome soundtrack, crops, posters, selected brand artwork and reference filmstrips are linked and omitted. Skill covers using the Micah avatar style by Micah Lanier / DiceBear have CC BY 4.0 attribution and change notes in studio/skill-cover-attribution.md.\n")
(dest/'LICENSE').write_bytes((src/'LICENSE').read_bytes())
print(len(records),"entries",len(locations),"paths",len(packed),"unique blobs",data.name)
