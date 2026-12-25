import onnx,numpy as np,onnxruntime as o,base64,json
from onnx import numpy_helper as nh,helper as h
m=onnx.load('small.onnx');g=m.graph;ini=list(g.initializer);del g.initializer[:];pre=[]
for t in ini:
    a=nh.to_array(t)
    if a.dtype==np.float32 and a.size>1000:g.initializer.append(nh.from_array(a.astype(np.float16),t.name+'_h'));pre.append(h.make_node('Cast',[t.name+'_h'],[t.name],to=1))
    else:g.initializer.append(t)
ns=list(g.node);del g.node[:];g.node.extend(pre+ns);onnx.checker.check_model(m);onnx.save(m,'beats.onnx')
x=np.abs(np.random.randn(1,1500,128)).astype('f4')
A,B=[o.InferenceSession(k).run(None,{'input_spectrogram':x}) for k in('small.onnx','beats.onnx')];print([abs(a-b).max() for a,b in zip(A,B)],len(pre))
