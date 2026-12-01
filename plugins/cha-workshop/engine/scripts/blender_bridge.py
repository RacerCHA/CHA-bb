import bpy, json, sys, math, re
from pathlib import Path
from mathutils import Vector, Matrix
import bmesh
cfg=json.loads(Path(sys.argv[sys.argv.index('--')+1]).read_text())
out=Path(cfg['outputDir']);out.mkdir(parents=True,exist_ok=True)
source=cfg.get('inputPath');scale=1.0
if source and Path(source).suffix.lower()=='.blend':
    bpy.ops.wm.open_mainfile(filepath=source,load_ui=False,use_scripts=False)
else:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.unit_settings.system='METRIC'
    bpy.context.scene.unit_settings.scale_length=1.0
    bpy.context.scene.unit_settings.length_unit='MILLIMETERS'
    if source:
        ext=Path(source).suffix.lower()
        if ext=='.obj':
            bpy.ops.wm.obj_import(filepath=source,forward_axis='Y',up_axis='Z')
            factor={'mm':.001,'cm':.01,'m':1.0}[cfg.get('units','mm')]
            for o in bpy.context.scene.objects:o.scale*=factor
        elif ext in ['.glb','.gltf']:bpy.ops.import_scene.gltf(filepath=source)
        else:raise ValueError('В Blender поддержаны .blend, .obj, .glb и .gltf')
scene=bpy.context.scene
factor=scene.unit_settings.scale_length if scene.unit_settings.system!='NONE' else 1.0
# Model scripts receive mm(value), converting millimetres to the scene's native units.
if cfg.get('code'):
    exec(compile(cfg['code'],'<3Dcad modeling>','exec'),{'bpy':bpy,'math':math,'Vector':Vector,'Matrix':Matrix,'mm':lambda v:v/((bpy.context.scene.unit_settings.scale_length if bpy.context.scene.unit_settings.system!='NONE' else 1.0)*1000),'OUTPUT_DIR':str(out)})
scene=bpy.context.scene
factor=scene.unit_settings.scale_length if scene.unit_settings.system!='NONE' else 1.0
bpy.context.view_layer.update()
objects=[];meshes=[]
for o in scene.objects:
    if o.type not in ['MESH','CURVE','SURFACE','FONT','META']:continue
    # Hidden helper geometry is excluded; it remains available in the native scene.
    if o.hide_render or o.hide_get() or any('STUDIO' in c.name.upper() or c.name.upper()=='GUIDE' for c in o.users_collection):continue
    meshes.append(o)
    ev=o.evaluated_get(bpy.context.evaluated_depsgraph_get());me=ev.to_mesh();pts=[ev.matrix_world@v.co for v in me.vertices]
    if not pts:ev.to_mesh_clear();continue
    lo=[min(p[i] for p in pts)*factor*1000 for i in range(3)];hi=[max(p[i] for p in pts)*factor*1000 for i in range(3)]
    bm=bmesh.new();bm.from_mesh(me);nonmanifold=sum(1 for e in bm.edges if not e.is_manifold);bm.free()
    o['cad_object_name']=o.name
    objects.append({'name':o.name,'dimensionsMm':[round(hi[i]-lo[i],4) for i in range(3)],'boundsMm':[lo,hi],'vertices':len(me.vertices),'nonManifoldEdges':nonmanifold,'type':o.type,'collections':[c.name for c in o.users_collection],'role':'context' if any(k in c.name.upper() for c in o.users_collection for k in ['CONTEXT','MONITOR','PROFILE','KEYBOARD','DEVICE']) or o.name.upper().startswith('HARDWARE') else 'part'})
    ev.to_mesh_clear()
if not objects:raise ValueError('В модели нет видимой геометрии')
if any(not all(math.isfinite(x) for x in o['dimensionsMm']) for o in objects):raise ValueError('Некорректные размеры геометрии')
# Pack images so the saved scene keeps its visual assets when copied.
for image in bpy.data.images:
    if image.source=='FILE' and not image.packed_file and image.filepath and not Path(bpy.path.abspath(image.filepath)).exists():raise ValueError('Не найден связанный файл изображения: '+image.filepath)
for library in bpy.data.libraries:
    if not Path(bpy.path.abspath(library.filepath)).exists():raise ValueError('Не найдена связанная библиотека: '+library.filepath)
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile(filepath=str(out/'scene.blend'))
bpy.ops.object.select_all(action='DESELECT')
for o in meshes:o.hide_set(False);o.select_set(True)
# glTF stores metres, independent of scene's display units.
# Export evaluated copies with unit conversion, leaving the saved native scene unchanged.
preview=[]
for original in meshes:
    ev=original.evaluated_get(bpy.context.evaluated_depsgraph_get());mesh=bpy.data.meshes.new_from_object(ev)
    ob=bpy.data.objects.new(original.name+'_preview',mesh);scene.collection.objects.link(ob)
    ob.matrix_world=Matrix.Scale(factor,4)@original.matrix_world;ob['cad_object_name']=original.name
    preview.append(ob)
bpy.ops.object.select_all(action='DESELECT')
for o in preview:o.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(out/'preview.glb'),export_format='GLB',use_selection=True,export_apply=True,export_extras=True,export_cameras=False,export_lights=False,export_yup=True)
for o in preview:bpy.data.objects.remove(o,do_unlink=True)
prints=[];checks=[]
if cfg.get('exportStl'):
    names=cfg.get('objectNames') or []
    if not names:raise ValueError('Для STL выберите конкретные печатные детали')
    if not set(names).issubset({o.name for o in meshes}):raise ValueError('Одна из выбранных деталей не найдена')
    (out/'print').mkdir(exist_ok=True)
    for i,name in enumerate(names):
        ob=bpy.data.objects[name];data=next(x for x in objects if x['name']==name)
        check={'name':name,'dimensionsMm':data['dimensionsMm'],'within300':all(x<=300.0001 for x in data['dimensionsMm']),'closedMesh':data['nonManifoldEdges']==0}
        if not check['within300']:raise ValueError(name+': превышен предел 300 мм, сначала разделите деталь')
        if not check['closedMesh']:raise ValueError(name+': сетка незамкнута; исправьте геометрию перед печатью')
        filename=f'print/{i+1:02d}_'+re.sub(r'[^\w\-]','_',name)+'.stl'
        bpy.ops.object.select_all(action='DESELECT');ob.select_set(True)
        bpy.ops.wm.stl_export(filepath=str(out/filename),export_selected_objects=True,global_scale=factor*1000,apply_modifiers=True,use_scene_unit=False)
        prints.append(filename);checks.append(check)
result={'objects':objects,'units':'mm','sceneUnitsToMm':factor*1000,'previewUnits':'m','printFiles':prints,'printChecks':checks,'checks':{'digitalGeometryInspected':True,'physicalFitVerified':False,'strengthVerified':False}}
(out/'geometry.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
