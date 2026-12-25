import onnx,numpy as np
from onnx import numpy_helper as nh,helper as h
for k in('small','large'):
    m=onnx.load(k+'.onnx');g=m.graph;ini=list(g.initializer);del g.initializer[:];pre=[]
    for t in ini:
        a=nh.to_array(t)
        if a.dtype==np.float32 and a.size>1000 and a.shape[-2:]!=(108,108):
            g.initializer.append(nh.from_array(a.astype(np.float16),t.name+'_h'));pre.append(h.make_node('Cast',[t.name+'_h'],[t.name],to=1))
        else:g.initializer.append(t)
    ns=list(g.node);del g.node[:];g.node.extend(pre+ns);onnx.checker.check_model(m);onnx.save(m,k+'16.onnx')
import onnxruntime as o
x=(np.random.randn(1,108,144)*1.7-2.2).astype('f4')
for k in('small','large'):print(k,abs(o.InferenceSession(k+'.onnx').run(None,{'x':x})[0]-o.InferenceSession(k+'16.onnx').run(None,{'x':x})[0]).max())
