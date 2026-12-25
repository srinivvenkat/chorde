import pickle,numpy as np,struct,io,zipfile
DT={'FloatStorage':np.float32,'LongStorage':np.int64,'DoubleStorage':np.float64}
class T:
    def __init__(s,*a):s.a=a
def load(p):
    z=zipfile.is_zipfile(p); store={}
    def rebuild(st,off,size,stride,*a): return ('T',st,off,size,stride)
    class U(pickle.Unpickler):
        def find_class(s,m,n):
            if n in DT:return n
            if n=='_rebuild_tensor_v2' or n=='_rebuild_tensor':return rebuild
            if (m,n)==('collections','OrderedDict'):
                from collections import OrderedDict;return OrderedDict
            if n=='_reconstruct' and 'multiarray' in m:return np._core.multiarray._reconstruct
            if n=='scalar' and 'multiarray' in m:return np._core.multiarray.scalar
            if m=='numpy' and n in('ndarray','dtype'):return getattr(np,n)
            if (m,n)==('_codecs','encode'):
                import _codecs;return _codecs.encode
            return T            # anything else becomes an inert placeholder, never executed
        def persistent_load(s,i):
            if i[0]=='storage':
                store.setdefault(i[2],i[1]);return i[2]
            return T()
    if z:
        zf=zipfile.ZipFile(p);root=[n for n in zf.namelist() if n.endswith('data.pkl')][0]
        o=U(io.BytesIO(zf.read(root))).load()
        raw={k:np.frombuffer(zf.read(root[:-8]+'data/'+k),DT[t]) for k,t in store.items()}
    else:
        f=open(p,'rb');[pickle.load(f) if i<2 else U(f).load() for i in range(3)]
        o=U(f).load();keys=U(f).load();raw={}
        for k in keys:
            n=struct.unpack('<q',f.read(8))[0];d=DT[store[k]] if k in store else np.float32
            raw[k]=np.frombuffer(f.read(n*np.dtype(d).itemsize),d)
    def ten(x):
        if isinstance(x,tuple) and x and x[0]=='T':
            _,st,off,size,stride=x
            b=raw[st][off:]
            return np.lib.stride_tricks.as_strided(b,size,[q*b.itemsize for q in stride]).copy()
        return x
    return {k:ten(v) for k,v in o['model'].items()},float(o['mean']),float(o['std'])
if __name__=='__main__':
    import sys
    for p in sys.argv[1:]:
        m,a,b=load(p);print(p,a,b,len(m),sum(v.size for v in m.values()))
        [print(k,v.shape) for k,v in list(m.items())[:22]+list(m.items())[-14:]]
