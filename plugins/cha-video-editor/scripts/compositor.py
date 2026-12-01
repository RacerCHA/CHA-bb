"""Original CHA-ve compositor. Input and output frames use premultiplied RGBA internally."""
import sys
import json
import bisect
import subprocess
from contextlib import ExitStack
import numpy as np
import cv2 as cv

cv.setNumThreads(2)
UNIT = np.float32([[0, 0], [1, 0], [1, 1], [0, 1]])


def interp(keys, frame):
    index = bisect.bisect_right(keys, frame, key=lambda k: k["frame"])
    a, b = keys[max(0, index - 1)], keys[min(index, len(keys) - 1)]
    k = np.clip((frame - a["frame"]) / max(1, b["frame"] - a["frame"]), 0, 1)
    return np.float32(a["points"]) * (1 - k) + np.float32(b["points"]) * k


def child(stack, args, **opts):
    proc = subprocess.Popen(args, stderr=sys.stderr, **opts)
    def stop():
        if proc.poll() is None:
            # A decoder producing unused tail frames may block on a full pipe;
            # FFmpeg flushes on SIGTERM, which would wait for its reader forever.
            proc.kill()
        proc.wait()
        for pipe in (proc.stdin, proc.stdout):
            if pipe is not None and not pipe.closed:
                pipe.close()
    stack.callback(stop)
    return proc


def decoder(stack, c, media, start, width, height, gray=False, fit="contain"):
    fps = c["fps"]
    scale = f"scale={width}:{height}"
    if fit == "contain" and not gray:
        scale += f":force_original_aspect_ratio=decrease,format=rgba64le,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black@0"
    pix = "gray" if gray else "rgba64le"
    if not gray:scale=media.get("colorFilter","format=rgba64le")+","+scale
    dec = {"vp8":"libvpx","vp9":"libvpx-vp9"}.get(media.get("alpha"))
    pre = ["-c:v",dec] if dec else []
    args = [c["ffmpeg"],"-v","error","-nostdin","-threads","2","-filter_threads","1",*pre]
    if media["kind"] != "image":
        args += ["-ss",str(start / fps)]
    handle=stack.enter_context(open(media["path"],"rb"))
    args += ["-protocol_whitelist","fd","-format_whitelist","mov,matroska,webm,avi,mpeg,mpegts,mxf,flv,asf,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,tiff_pipe,gif,gif_pipe,apng","-max_pixels","72000000","-max_streams","64","-fd",str(handle.fileno()),"-i","fd:","-an","-sn","-map","0:v:0","-vf",f"fps={c['rate']},{scale}" if media["kind"] != "image" else scale,"-pix_fmt",pix,"-f","rawvideo","pipe:1"]
    proc = child(stack,args,stdout=subprocess.PIPE,pass_fds=(handle.fileno(),),cwd=c.get("dir"))
    size = width * height * (1 if gray else 8)
    shape = (height,width) if gray else (height,width,4)
    last = None
    def read():
        nonlocal last
        if media["kind"] == "image" and last is not None:
            return last
        data = proc.stdout.read(size)
        if not data:
            if proc.wait() or last is None:
                raise ValueError("Исходник не содержит кадра в заданном диапазоне")
            return last
        if len(data) != size:
            raise ValueError("Неполный кадр исходника")
        last=np.frombuffer(data,np.uint8 if gray else "<u2").reshape(shape)
        if not gray:
            last = last.astype(np.float32) / 65535
            last[:,:,:3] *= last[:,:,3:]
        return last
    return read


def track(c):
    m = c["media"]
    scale = min(1, 720 / max(m["width"],m["height"]))
    w,h = max(16,round(m["width"]*scale)),max(16,round(m["height"]*scale))
    size=np.float32([w-1,h-1])
    rng = c["last"]-c["first"]+1
    with ExitStack() as stack:
        read=decoder(stack,c,m,c["first"],w,h,True)
        # Disk-backed images permit bidirectional tracking without retaining an entire shot in RAM.
        import tempfile
        handle=stack.enter_context(tempfile.TemporaryFile())
        store=np.memmap(handle,shape=(rng,h,w),dtype=np.uint8,mode="w+")
        for i in range(rng):store[i]=read()
        reference=c["reference"]-c["first"]
        out={reference:{"frame":c["reference"],"points":c["points"],"confidence":1}}
        for direction in (-1,1):
            points=np.float32(c["points"])*size
            for i in range(reference+direction,-1 if direction<0 else rng,direction):
                prev,cur=store[i-direction],store[i]
                valid=np.zeros((h,w),np.uint8)
                if len(points)==4:
                    cv.fillPoly(valid,[np.int32(points)],255)
                else:
                    cv.circle(valid,tuple(np.int32(points[0])),max(8,round(min(w,h)*.055)),255,-1)
                feat=cv.goodFeaturesToTrack(prev,240,.007,3,mask=valid)
                confidence=0.0
                if feat is not None and len(feat)>=3:
                    flags=dict(winSize=(23,23),maxLevel=4,criteria=(cv.TERM_CRITERIA_EPS|cv.TERM_CRITERIA_COUNT,30,.01))
                    nxt,ok,_=cv.calcOpticalFlowPyrLK(prev,cur,feat,None,**flags)
                    back,ok2,_=cv.calcOpticalFlowPyrLK(cur,prev,nxt,None,**flags)
                    match=(ok[:,0]>0)&(ok2[:,0]>0)&(np.linalg.norm(feat[:,0]-back[:,0],axis=1)<1.5)
                    a,b=feat[match,0],nxt[match,0]
                    if len(points)==4 and len(a)>=5:
                        matrix,good=cv.findHomography(a,b,cv.RANSAC,2)
                        if matrix is not None and good.sum()>=5:
                            proposal=cv.perspectiveTransform(points[None],matrix)[0]
                            area=cv.contourArea(points)
                            if cv.isContourConvex(proposal) and area*.45<cv.contourArea(proposal)<area*2.1:
                                points=proposal;confidence=float(good.sum()/len(feat))
                    elif len(points)==1 and len(a)>=3:
                        delta=np.median(b-a,axis=0)
                        points=points+delta
                        confidence=float(np.sum(np.linalg.norm(b-a-delta,axis=1)<2)/len(feat))
                out[i]={"frame":i+c["first"],"points":(points/size).tolist(),"confidence":round(confidence,4)}
        return [out[i] for i in sorted(out)]


def matrix(a,b):
    if len(a)==1:
        delta=(b-a)[0]
        return np.float64([[1,0,delta[0]],[0,1,delta[1]],[0,0,1]])
    return cv.getPerspectiveTransform(np.float32(a),np.float32(b))


def straight(x):
    return x[:,:,:3] / np.maximum(x[:,:,3:],1e-8)


def render(c):
    w,h=c["width"],c["height"]
    size=np.float32([w-1,h-1]); px=UNIT*size
    nodes={n["id"]:n for n in c["graph"]["nodes"]}
    tracks={v["id"]:v for v in c.get("tracks",[])}
    def tracked(n,frame):
        tr=tracks[n["track"]]; m=c["media"][tr["media"]]
        factor=min(w/m["width"],h/m["height"])
        dims=np.float32([m["width"]*factor-1,m["height"]*factor-1])
        offset=(size-dims)*.5
        a=interp(tr["keys"],tr["reference"])*dims+offset
        b=interp(tr["keys"],frame+n.get("offset",0))*dims+offset
        return a,b
    with ExitStack() as stack:
        decoders={}
        def frame_at(at):
            images={}
            def evaluate(uid):
                if uid in images:return images[uid]
                n=nodes[uid];typ=n["type"]
                if typ=="source":
                    if uid not in decoders:decoders[uid]=decoder(stack,c,c["media"][n["media"]],n["source"]+at,w,h,fit=n.get("fit","contain"))
                    result=decoders[uid]()
                elif typ=="merge":
                    bg,fg=evaluate(n["background"]),evaluate(n["foreground"])*n["opacity"]
                    alpha=fg[:,:,3:];result=fg+bg*(1-alpha)
                    if n["mode"]!="over":
                        a,b=straight(bg),straight(fg)
                        blend={"screen":lambda:1-(1-a)*(1-b),"multiply":lambda:a*b,"add":lambda:np.minimum(1,a+b)}[n["mode"]]()
                        result[:,:,:3]+=alpha*bg[:,:,3:]*(blend-b)
                else:
                    img=evaluate(n["input"])
                    if typ=="blur":
                        result=cv.GaussianBlur(img,(0,0),n["radius"],borderType=cv.BORDER_CONSTANT) if n["radius"]>.01 else img
                    elif typ=="transform":
                        corners=np.float32(n.get("corners",UNIT))*size
                        if n.get("track"):
                            a,b=tracked(n,at); b=a+(b-a)*n["strength"]
                            if n["mode"]=="cornerPin":
                                corners=cv.perspectiveTransform(corners[None],matrix(px,b))[0]
                            else:
                                m=matrix(b,a) if n["mode"]=="stabilize" else matrix(a,b)
                                corners=cv.perspectiveTransform(corners[None],m)[0]
                        corners=(corners-size/2)*n["zoom"]+size/2
                        result=cv.warpPerspective(img,matrix(px,corners),(w,h),flags=cv.INTER_LINEAR)
                    elif typ=="mask":
                        keys=n["keys"];base={"frame":0,"points":n["points"]}
                        poly=interp(keys if keys and keys[0]["frame"]==0 else [base,*keys],at)*size
                        if n.get("track"):
                            a,b=tracked(n,at)
                            poly=cv.perspectiveTransform(np.float32(poly)[None],matrix(a,b))[0]
                        mask=np.zeros((h,w),np.uint8);cv.fillPoly(mask,[np.int32(np.round(poly*16))],255,cv.LINE_AA,4)
                        if n["feather"]>.01:mask=cv.GaussianBlur(mask,(0,0),n["feather"])
                        alpha=mask.astype(np.float32)/255
                        result=img*((1-alpha if n["invert"] else alpha)[:,:,None])
                    elif typ=="key":
                        rgb=straight(img);color=np.float32(c.get("keyColors",{}).get(uid,[int(n["color"][i:i+2],16)/255 for i in (1,3,5)]))
                        luma=np.float32([.2126,.7152,.0722])
                        chroma=rgb-np.sum(rgb*luma,axis=2)[:,:,None];target=color-np.dot(color,luma)
                        dist=np.linalg.norm(chroma-target,axis=2)/1.4
                        k=np.clip((dist-n["tolerance"])/max(n["softness"],1e-5),0,1)
                        k=k*k*(3-2*k)
                        axis=target/max(np.linalg.norm(target),1e-6)
                        spill=np.maximum(0,np.sum(chroma*axis,axis=2))*n["spill"]
                        corrected=np.clip(rgb-spill[:,:,None]*axis,0,1)
                        alpha=img[:,:,3:]*k[:,:,None]
                        result=np.concatenate((corrected*alpha,alpha),axis=2)
                    else:raise ValueError("Неизвестный узел")
                images[uid]=result;return result
            img=evaluate(c["graph"]["output"])
            return np.uint16(np.rint(np.clip(np.concatenate((straight(img),img[:,:,3:]),axis=2),0,1)*65535))
        if c.get("single"):
            rgba=frame_at(c["start"])
            if c.get("screenFilter"):
                subprocess.run([c["ffmpeg"],"-v","error","-y","-f","rawvideo","-pix_fmt","rgba64le","-s",f"{w}x{h}","-i","pipe:0","-vf",c["screenFilter"],"-frames:v","1",c["output"]],input=rgba.tobytes(),cwd=c["dir"],check=True)
            elif not cv.imwrite(c["output"],cv.cvtColor(rgba,cv.COLOR_RGBA2BGRA)):
                raise ValueError("Не удалось сохранить кадр")
            return
        mat,pri,trc=("bt2020nc","bt2020","smpte2084") if c.get("wide") else ("bt709","bt709","iec61966-2-1")
        conversion="scale=out_color_matrix="+("bt2020" if c.get("wide") else "bt709")+":in_range=pc:out_range=tv,format=yuva444p10le,setparams=range=limited:colorspace="+mat+":color_primaries="+pri+":color_trc="+trc
        out=child(stack,[c["ffmpeg"],"-v","error","-nostdin","-y","-f","rawvideo","-pix_fmt","rgba64le","-s",f"{w}x{h}","-r",c["rate"],"-i","pipe:0","-threads","3","-vf",conversion,"-c:v","prores_ks","-profile:v","4","-pix_fmt","yuva444p10le","-color_range","tv","-colorspace",mat,"-color_primaries",pri,"-color_trc",trc,"-bsf:v","prores_metadata=color_primaries="+pri+":color_trc="+("16" if c.get("wide") else "13")+":colorspace="+mat,"-movflags","+write_colr",c["output"]],stdin=subprocess.PIPE)
        for at in range(c["start"],c["start"]+c["count"]):out.stdin.write(frame_at(at).tobytes())
        out.stdin.close()
        if out.wait():raise ValueError("Не удалось записать RGBA композиции")


if __name__=="__main__":
    config=json.load(sys.stdin)
    if config["action"]=="track":print(json.dumps(track(config),allow_nan=False))
    else:render(config)
