// Only one-to-one analytic curves can map a key's progress back to one time.
// Rendering uses the composition's own runtime; this is the source editor's inverse.
export function analyticEase(name:string):((progress:number)=>number)|null{
  const [family,mode="out"]=name.toLowerCase().split(".");
  const orders:Record<string,number>={power0:1,linear:1,power1:2,quad:2,power2:3,cubic:3,power3:4,quart:4,power4:5,quint:5,strong:5};
  let inward:(p:number)=>number;
  if(Object.hasOwn(orders,family))inward=p=>p**orders[family];
  else if(family==="sine")inward=p=>1-Math.cos(p*Math.PI/2);
  else if(family==="circ")inward=p=>1-Math.sqrt(1-p*p);
  else if(family==="expo")inward=p=>p===0?0:2**(10*(p-1));
  else return null;
  if(mode==="in"||mode==="easein")return inward;
  if(mode==="out"||mode==="easeout")return p=>1-inward(1-p);
  if(mode==="inout"||mode==="easeinout")return p=>p<.5?inward(2*p)/2:1-inward(2-2*p)/2;
  return null;
}
