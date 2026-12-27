// 卡片：每张只提交一个顶点，翻滚、圆角和抗锯齿都在像素阶段完成。
export const CARD_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec4 aPA; layout(location=1) in vec2 aXA; layout(location=2) in vec4 aCA; // xyz+大小；转角+标记；颜色
layout(location=3) in vec4 aPB; layout(location=4) in vec2 aXB; layout(location=5) in vec4 aCB;
layout(location=6) in vec4 aSeed; layout(location=7) in float aDelay;                           // 随机 xyz+天序；出发次序
uniform float uT,uTime,uAspect,uSpread,uChaos,uScan,uPx,uPush,uFade; uniform vec2 uPtr; uniform vec3 uCA,uCB; uniform vec4 uMA,uMB;
flat out vec4 vCol; flat out vec4 vRot; flat out vec3 vN; flat out vec2 vPx; // 颜色；卡片横轴与纵轴；法线；卡片与点的像素大小
const float D=3.4, TAU=6.2831853;
// 1 迎面跑道 2 沿 ∞ 循环 3 旋转线圈 4 落沙 5 万花筒 6 脊线呼吸 7 杯中液面 8 轻轻摇摆
// X、Y 是卡片自身的横轴和纵轴；lum 明暗；al 透明度
void place(inout vec3 p, inout float rz, float k, vec4 m, out vec3 X, out vec3 Y, out float lum, out float al){
  lum=1.; al=1.; bool solid=false;
  if(m.x==1.){ float q=fract(p.y+uTime*m.y*k); p=vec3(p.x,p.z,mix(m.z,m.w,q)); al=smoothstep(0.,.22,q); vec2 d=normalize(p.xy+1e-5); X=vec3(d.y,-d.x,0.); Y=vec3(d,0.); solid=true; }
  else if(m.x==2.){ float u=p.x+uTime*m.y,s=sin(u),c=cos(u),d=1.+s*s; vec2 q=vec2(c/d,s*c/d*1.25),t=normalize(vec2(s*(s*s-3.),(1.-3.*s*s)*1.25)); p=vec3(q*m.z+vec2(-t.y,t.x)*p.y,.012*s); rz=atan(t.y,t.x); }
  else if(m.x==3.){ if(k<.5){ float a=p.x+uTime*m.y,c=cos(a),s=sin(a); vec3 q=vec3(c*p.z,p.y,s*p.z); X=vec3(-s,0.,c); Y=vec3(0.,1.,0.); float ct=cos(m.z),st=sin(m.z),cl=cos(m.w),sl=sin(m.w);
      mat3 R=mat3(cl,sl,0.,-sl,cl,0.,0.,0.,1.)*mat3(1.,0.,0.,0.,ct,st,0.,-st,ct); p=R*q; X=R*X; Y=R*Y; lum=s>0.?.90+.14*s:.60-.10*s; solid=true; } }
  else if(m.x==4.){ if(k>1.5){ float s=smoothstep(0.,.012,(uTime-m.w)/m.y-(k-2.)*.985); p=vec3(s<.5?p.xy:vec2(p.z,rz),0.); al=abs(s*2.-1.); rz=0.; }
    else if(k>.5){ float q=fract(rz+uTime*1.7),t=uTime-q/1.7; p=vec3(p.x,mix(.02,m.z,q*q*.7+q*.3),-.001); al=step(m.w,t)*step(t,m.w+m.y); rz=0.; } }
  else if(m.x==5.){ float w=TAU/m.z,a=(k+(mod(k,2.)<.5?p.y:1.-p.y))*w+uTime*m.y,l=p.x*m.w; p=vec3(cos(a)*l,sin(a)*l,0.); rz=a; }
  else if(m.x==6.){ p.y+=rz*.07*sin(uTime*1.1+p.x*2.2+p.y*3.); lum=1.+.55*exp(-pow((fract(uTime*.11)*1.5-.25-k)*13.,2.)); rz=0.; }
  else if(m.x==7.){ if(k>.5){ float q=mod(uTime-m.w,8.)/8.,L=q<.68?1.-smoothstep(.10,.60,q):smoothstep(.72,.92,q),h=m.z-m.y,t0=(p.y-m.y)/h,t1=t0-(1.-L); al=smoothstep(-.004,.004,t1); p.x*=(26.2+9.*max(t1,0.))/(26.2+9.*t0); p.y=m.y+h*t1+.006*sin(p.x*12.+uTime*2.8)*smoothstep(.3,1.,t0)*step(.03,L); } rz=0.; }
  else if(m.x==8.){ float a=m.y*sin(uTime*m.z),c=cos(a),s=sin(a); p.xy=mat2(c,s,-s,c)*p.xy; p.y+=.012*sin(uTime*m.z*1.7); rz+=a; }
  if(!solid){ float c=cos(rz),s=sin(rz); X=vec3(c,s,0.); Y=vec3(-s,c,0.); }
}
// 万花筒花纹：x 半径 0–1，y 扇区内 0–1。第 0 片是新内容，其余是它的倒影
vec3 kal(vec2 q,float t,bool fresh){
  float v=sin(q.x*12.5-t*.55+2.3*cos(q.y*3.1416))+.85*sin(q.x*6.+q.y*5.2+t*.35)+.7*cos(q.y*9.4-t*.3+q.x*4.5); int i=int(mod(floor(v*1.35+20.),6.));
  return fresh?(i==0?vec3(1.,.84,.33):i==1?vec3(1.,.60,.16):i==2?vec3(1.,.95,.76):i==3?vec3(.98,.35,.29):i==4?vec3(1.,.73,.20):vec3(1.,.90,.55))
              :(i==0?vec3(.37,.92,.83):i==1?vec3(.05,.56,.62):i==2?vec3(.86,1.,.96):i==3?vec3(.16,.33,.72):i==4?vec3(.13,.76,.74):vec3(.55,.49,.93));
}
mat3 axisAngle(vec3 a,float t){ float c=cos(t),s=sin(t),k=1.-c; return mat3(c+a.x*a.x*k,a.y*a.x*k+a.z*s,a.z*a.x*k-a.y*s,a.x*a.y*k-a.z*s,c+a.y*a.y*k,a.z*a.y*k+a.x*s,a.x*a.z*k+a.y*s,a.y*a.z*k-a.x*s,c+a.z*a.z*k); }
void main(){
  vec3 h=aSeed.xyz*2.-1., p=aPB.xyz; float rz=aXB.x, size=aPB.w, air=0., e=1.; vec4 col=aCB; bool fly=uT<1.; vec3 X,Y; float lum,al;
  if(uMB.x==5.) col.rgb=kal(aPB.xy,uTime,aXB.y<.5); place(p,rz,aXB.y,uMB,X,Y,lum,al); p+=uCB;
  if(fly){
    float ti=clamp(uT*(1.+uSpread)-aDelay*uSpread,0.,1.); e=ti*ti*ti*(ti*(ti*6.-15.)+10.); air=sin(3.14159265*ti); air*=air;
    vec3 A=aPA.xyz,X0,Y0; float ra=aXA.x,l0,a0; place(A,ra,aXA.y,uMA,X0,Y0,l0,a0); A+=uCA; vec3 v=p-A; lum=mix(l0,lum,e); al=mix(a0,al,e); X=normalize(mix(X0,X,e)+1e-4); Y=mix(Y0,Y,e); p=mix(A,p,e);
    float w=air*uChaos*1.12; p+=w*(h*vec3(.42,.36,.5)+vec3(-v.y,v.x,0.)*(.22+.25*h.x)+vec3(0.,0.,.28));
    p+=w*.10*vec3(sin(p.y*5.+uTime*1.3+h.x*3.),cos(p.x*4.+uTime*1.1+h.y*3.),sin(uTime+h.z*6.));
    size=mix(aPA.w,size,e)*(1.+air*uChaos*.9); size=mix(size,max(size,.0118+.0050*aSeed.z),air*min(1.,uChaos*1.4)); vec4 c0=aCA; if(uMA.x==5.) c0.rgb=kal(aPA.xy,uTime,aXA.y<.5); col=mix(c0,col,smoothstep(.25,.8,ti));
  }
  float px=size*uPx*D/max(D-p.z,.05); size*=mix(1.13,1.,smoothstep(3.5,11.,px)); // 小卡片补满缝隙，避免网纹
  if(uScan>=0.){ float d=aSeed.w-uScan,hot=exp(-d*d*26000.)*step(uScan,.9999); col.a*=mix(.13,1.,1.-smoothstep(0.,.004,d)); size*=1.+hot*.9; col.rgb=mix(col.rgb,vec3(1.),hot*.4); }
  float push=0.; if(uPush>.001){ vec2 d=p.xy-uPtr; float q=dot(d,d); if(q<.2){ push=uPush*exp(-q*42.); p.xy+=normalize(d+1e-5)*push*.075; p.z+=push*.10*(.4+aSeed.x); } }
  float pw=D-p.z; if(pw<.14||size<=0.||col.a<=.003){ gl_Position=vec4(2.,2.,2.,1.); gl_PointSize=0.; return; }
  float turn=(fly&&uChaos>.05?e*TAU*(floor(aSeed.y*2.)+1.):0.)+push*2.4*h.x; vec3 n=normalize(cross(X,Y)); Y=cross(n,X);
  if(abs(turn)>.0001){ mat3 M=axisAngle(normalize(h.zxy+vec3(.01,.02,.03)),turn); n=M*n; X=M*X; Y=M*Y; } if(n.z<0.){ n=-n; X=-X; } // 翻滚；背面朝前时翻过来
  const vec3 L=vec3(-.338453,.725256,.599545); float lift=max(smoothstep(0.,.25,air),push); col.a*=al*uFade; col.rgb*=lum; col.rgb*=1.+(aSeed.x-.5)*.10*(1.-smoothstep(10.,24.,px));
  float lit=1.+lift*(max(.60,1.+(dot(n,L)-L.z)*.55)-1.); col.rgb=lit<1.?col.rgb*lit:col.rgb+(lit-1.)*.6*(1.-col.rgb); if(air>.01) col.rgb+=(1.-col.rgb)*air*.32*pow(max(dot(reflect(-L,n),normalize(vec3(0.,0.,D)-p)),0.),22.);
  float s1=size*uPx*D/pw; s1+=(1.-smoothstep(5.,14.,s1))*(1.-air); vCol=col; vRot=vec4(X.xy,Y.xy); vN=n; bool spin=s1>3.5; vPx=vec2(s1,(spin?s1*1.42:s1)+1.6);
  gl_Position=vec4(p.x*D/uAspect,p.y*D,-p.z/7.*pw,pw); gl_PointSize=vPx.y;
}`;

export const CARD_FRAGMENT = `#version 300 es
precision highp float; flat in vec4 vCol; flat in vec4 vRot; flat in vec3 vN; flat in vec2 vPx; uniform float uHard; out vec4 o;
void main(){
  vec2 q=(gl_PointCoord-.5)*vec2(vPx.y,-vPx.y); float half_=vPx.x*.5, s; vec2 u=q/vPx.x; // 以像素计的偏移
  if(vPx.x>3.5){ float k=max(vN.z,.10); q=vec2(q.x*vRot.w-q.y*vRot.z,q.y*vRot.x-q.x*vRot.y)/k; // 从屏幕偏移还原到卡片自身坐标
    u=q/vPx.x; float r=half_*.44*smoothstep(3.5,9.,vPx.x); vec2 e=abs(q)-(half_-r); s=(length(max(e,0.))+min(max(e.x,e.y),0.)-r)*mix(1.,k,.6);
  } else { vec2 e=abs(q)-half_*sqrt(max(vN.z,.15)); s=max(e.x,e.y); }
  float k_=clamp(.5-s,0.,1.); if(uHard>.5) k_=step(.45,k_); float a=vCol.a*k_; if(a<.02) discard; vec3 c=vCol.rgb;
  if(vPx.x>11.){ float px=1.4/vPx.x,b=.028+px; float l=(1.-smoothstep(.028,b,abs(u.y-.08)))*step(-.3,u.x)*step(u.x,.3);
    l=max(l,(1.-smoothstep(.028,b,abs(u.y+.08)))*step(-.3,u.x)*step(u.x,.14)); l=max(l,(1.-smoothstep(.028,b,abs(u.y+.24)))*step(-.3,u.x)*step(u.x,.22)); l=max(l,1.-smoothstep(.055,.055+px,length(u-vec2(-.245,.25))));
    c=mix(c,vec3(1.),l*.55*smoothstep(11.,24.,vPx.x)); }
  o=vec4(c*a,a);
}`;

// 背景：纯色；读与写一幕叠三层平涂海水；总结一幕画色块。
export const BACKDROP_VERTEX = `#version 300 es
out vec2 v; void main(){ v=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.; gl_Position=vec4(v,0.,1.); }`;

export const BACKDROP_FRAGMENT = `#version 300 es
precision highp float; in vec2 v; out vec4 o; uniform vec3 uBg; uniform float uAsp,uSea,uSeaY,uTm,uWall,uPxl; uniform int uN; uniform vec4 uR[12]; uniform vec3 uRC[12];
void main(){ vec2 q=v*vec2(uAsp,1.); vec3 c=uBg;
  if(uSea>.002){ vec3 s=c; float w=uSeaY+.007*sin(q.x*6.+uTm*1.1)+.004*sin(q.x*13.-uTm*.8);
    s=mix(s,vec3(.196,.588,.878),1.-smoothstep(-uPxl,uPxl,q.y-w)); s=mix(s,vec3(.075,.404,.733),1.-smoothstep(-uPxl,uPxl,q.y-(uSeaY-.34+.016*sin(q.x*3.4-uTm*.6)))); s=mix(s,vec3(.035,.255,.541),1.-smoothstep(-uPxl,uPxl,q.y-(uSeaY-.74+.020*sin(q.x*2.6+uTm*.45)))); c=mix(c,s,uSea); }
  if(uWall>.002) for(int i=0;i<uN;i++){ vec4 r=uR[i]; vec2 d=abs(q-r.xy)-r.zw+.042; float s=length(max(d,0.))+min(max(d.x,d.y),0.)-.042; c=mix(c,uRC[i],uWall*(1.-smoothstep(-uPxl,uPxl,s))); }
  o=vec4(c,1.); }`;
