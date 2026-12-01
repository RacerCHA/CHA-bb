import sys,json,re
from pathlib import Path
import FreeCAD,Part,MeshPart
cfg=json.loads(Path(sys.argv[1]).read_text());out=Path(cfg['outputDir'])
source=cfg.get('inputPath')
if source and Path(source).suffix.lower()=='.fcstd':doc=FreeCAD.openDocument(source)
else:
 doc=FreeCAD.newDocument('3Dcad')
 if source:Part.insert(source,doc.Name)
if cfg.get('code'):exec(compile(cfg['code'],'<3Dcad CAD>','exec'),{'FreeCAD':FreeCAD,'Part':Part,'doc':doc,'OUTPUT_DIR':str(out)})
doc.recompute();objects=[o for o in doc.Objects if hasattr(o,'Shape') and not o.Shape.isNull() and o.TypeId not in ['Sketcher::SketchObject'] and (not hasattr(o,'ViewObject') or o.ViewObject is None or o.ViewObject.Visibility)]
if not objects:raise ValueError('Нет CAD-тел')
# Exclude internal features of PartDesign bodies; export visible terminal shapes.
children={x.Name for o in objects if o.TypeId=='PartDesign::Body' for x in o.Group}
consumed={dep.Name for obj in objects for dep in obj.OutList if dep in objects}
objects=[o for o in objects if o.Name not in children and o.Name not in consumed]
bodies=[];offset=1;lines=[];individual=[]
(out/'cad-parts').mkdir(exist_ok=True)
for i,o in enumerate(objects):
 shape=o.Shape
 if not shape.isValid() or not shape.Solids:raise ValueError(o.Label+': невалидное или незамкнутое CAD-тело')
 bb=shape.BoundBox;bodies.append({'name':o.Label,'valid':shape.isValid(),'solids':len(shape.Solids),'faces':len(shape.Faces),'dimensionsMm':[round(bb.XLength,4),round(bb.YLength,4),round(bb.ZLength,4)],'volumeMm3':shape.Volume})
 filename='cad-parts/'+str(i+1)+'_'+re.sub(r'[^\w-]','_',o.Label)+'.step';Part.export([o],str(out/filename));individual.append(filename)
 mesh=MeshPart.meshFromShape(Shape=shape,LinearDeflection=0.08,AngularDeflection=0.15,Relative=False)
 vertices,triangles=mesh.Topology;lines.append('o '+o.Name)
 for p in vertices:lines.append('v %.9f %.9f %.9f'%(p.x,p.y,p.z))
 for f in triangles:lines.append('f '+' '.join(str(j+offset) for j in f))
 offset+=len(vertices)
(out/'cad-preview.obj').write_text('\n'.join(lines)+'\n')
doc.saveAs(str(out/'source.FCStd'));Part.export(objects,str(out/'assembly.step'))
roundtrip=Part.Shape();roundtrip.read(str(out/'assembly.step'))
if not roundtrip.isValid() or len(roundtrip.Solids)!=sum(x['solids'] for x in bodies):raise ValueError('STEP не прошёл повторное чтение')
(out/'cad-checks.json').write_text(json.dumps({'cadBodies':bodies,'cadPartFiles':individual,'stepRoundTripValid':True,'plasticityGuiVerified':False},ensure_ascii=False,indent=2))
