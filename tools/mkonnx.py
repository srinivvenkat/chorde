import numpy as np,onnx,math,sys
from onnx import helper as h,numpy_helper as nh,TensorProto as P
from load import load
def build(ck,out,ncls):
    m,mean,std=load(ck);init=[];nodes=[];c=[0]
    def I(a,n=None):
        n=n or f'c{len(init)}';init.append(nh.from_array(np.asarray(a),n));return n
    def N(op,ins,**k):
        c[0]+=1;o=f't{c[0]}';nodes.append(h.make_node(op,ins,[o],**k));return o
    W=lambda k:m[k].astype(np.float32)
    eps=I(np.float32(1e-6));d127=I(np.float32(127));ax=I(np.array([-1],np.int64))
    def LN(x,p):
        mu=N('ReduceMean',[x],axes=[-1],keepdims=1);d=N('Sub',[x,mu])
        v=N('ReduceSum',[N('Mul',[d,d]),ax],keepdims=1);s=N('Sqrt',[N('Div',[v,d127])])
        return N('Add',[N('Mul',[I(W(p+'.gamma')),N('Div',[d,N('Add',[s,eps])])]),I(W(p+'.beta'))])
    L=108
    up=np.triu(np.full((L,L),-1e9,np.float32),1)[None,None];masks=[I(up),I(up.swapaxes(2,3).copy())]
    sh=I(np.array([1,L,4,32],np.int64));sh2=I(np.array([1,L,128],np.int64));sc=I(np.float32(32**-.5))
    def MHA(x,p,mask):
        q,k,v=[N('Transpose',[N('Reshape',[N('MatMul',[x,I(W(f'{p}.{n}_linear.weight').T.copy())]),sh])],perm=pm) for n,pm in(('query',[0,2,1,3]),('key',[0,2,3,1]),('value',[0,2,1,3]))]
        a=N('Softmax',[N('Add',[N('MatMul',[N('Mul',[q,sc]),k]),mask])],axis=-1)
        o=N('Reshape',[N('Transpose',[N('MatMul',[a,v])],perm=[0,2,1,3]),sh2])
        return N('MatMul',[o,I(W(p+'.output_linear.weight').T.copy())])
    def FF(x,p):
        x=N('Transpose',[x],perm=[0,2,1])
        for i in(0,1):x=N('Relu',[N('Conv',[x,I(W(f'{p}.layers.{i}.conv.weight')),I(W(f'{p}.layers.{i}.conv.bias'))],pads=[1,1],kernel_shape=[3])])
        return N('Transpose',[x],perm=[0,2,1])
    def BL(x,p,mask):
        x=N('Add',[x,MHA(LN(x,p+'.layer_norm_mha'),p+'.multi_head_attention',mask)])
        return N('Add',[x,FF(LN(x,p+'.layer_norm_ffn'),p+'.positionwise_convolution')])
    R='self_attn_layers.'
    x=N('Div',[N('Sub',['x',I(np.float32(mean))]),I(np.float32(std))])
    x=N('MatMul',[x,I(W(R+'embedding_proj.weight').T.copy())])
    inv=np.exp(np.arange(64)*-(math.log(1e4)/63));t=np.arange(L)[:,None]*inv[None]
    x=N('Add',[x,I(np.concatenate([np.sin(t),np.cos(t)],1)[None].astype(np.float32))])
    for l in range(8):
        p=f'{R}self_attn_layers.{l}'
        y=N('Concat',[BL(x,p+'.attn_block',masks[0]),BL(x,p+'.backward_attn_block',masks[1])],axis=2)
        x=N('Add',[N('MatMul',[y,I(W(p+'.linear.weight').T.copy())]),I(W(p+'.linear.bias'))])
    x=LN(x,R+'layer_norm')
    x=N('Add',[N('MatMul',[x,I(W('output_layer.output_projection.weight').T.copy())]),I(W('output_layer.output_projection.bias'))])
    nodes.append(h.make_node('Softmax',[x],['p'],axis=-1))
    g=h.make_graph(nodes,'btc',[h.make_tensor_value_info('x',P.FLOAT,[1,L,144])],[h.make_tensor_value_info('p',P.FLOAT,[1,L,ncls])],init)
    mo=h.make_model(g,opset_imports=[h.make_opsetid('',17)]);mo.ir_version=8
    onnx.checker.check_model(mo);onnx.save(mo,out)
build('btc_model.pt','small.onnx',25);build('btc_model_large_voca.pt','large.onnx',170)
