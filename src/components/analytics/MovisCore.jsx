import { shouldReduceMotion } from '@/lib/appMotion.mjs';
import JarvisDotSphere from './JarvisDotSphere';
import { useEffect, useRef, useState } from 'react';
const VERTEX = `
attribute vec3 position; attribute float glow;
uniform float time; uniform mediump float group; uniform float aspect; uniform float pixelRatio; uniform float energy;
varying float light; varying float depth;
mat3 rx(float a){float c=cos(a),s=sin(a);return mat3(1.,0.,0.,0.,c,s,0.,-s,c);}
mat3 ry(float a){float c=cos(a),s=sin(a);return mat3(c,0.,-s,0.,1.,0.,s,0.,c);}
mat3 rz(float a){float c=cos(a),s=sin(a);return mat3(c,s,0.,-s,c,0.,0.,0.,1.);}
void main(){
 vec3 p=position;
 if(group < .5) {
   float pulse=sin(p.y*13.+time*1.6+sin(p.x*8.))*cos(p.z*10.-time);
   p*=1.+pulse*(.026+.022*energy);
   p=rx(.34*sin(time*.28))*ry(time*.22)*p;
 } else if(group<3.5) {
   float tilt=1.32+.14*sin(time*.28+group);
   float roll=(group-2.)*.46+.13*sin(time*.23);
   p=rz(roll)*rx(tilt)*rz(time*(group==2.?-.21:.15))*p;
 } else {
   p=ry(time*.48)*rx(.6+sin(time*.3)*.35)*p;
 }
 float zoom=2.56/(4.4-p.z);
 gl_Position=vec4(p.x*zoom/aspect,p.y*zoom,0.,1.);
 float radius=length(p);
 float limb=1.-abs(p.z)/max(.01,radius);
 float scan=pow(max(0.,cos(p.y*6.-time*2.)),16.);
 depth=smoothstep(-1.2,1.2,p.z);
 light=glow*(.18+depth*.86+scan*.38);
 if(group<.5) light*=.65+1.9*pow(limb,3.);
 if(group>3.5) light*=1.2+energy;
 if(group>.5 && group<3.5 && p.z<0.) light*=smoothstep(.36,.56,length(gl_Position.xy));
 gl_PointSize=(1.8+glow*2.4+energy)*pixelRatio*zoom;
}`;
const FRAGMENT = `precision mediump float;
varying float light;
varying float depth;
uniform float points;
uniform vec3 tint;
uniform mediump float group;
void main(){
 float a=light;
 if(points>.5){
   float r=length(gl_PointCoord-.5)*2.;
   a*=1.-smoothstep(.05,1.,r);
 }
 vec3 color=mix(tint*vec3(.3,.42,.93),tint,depth);
 if(group>3.5) color=mix(vec3(1.,.33,.045),vec3(1.,.87,.42),depth);
 gl_FragColor=vec4(color,a);
}`;

const TAU = Math.PI * 2;
function pointShell(count) {
  const vertices = [];
  for (let i=0; i<count; i++) {
    const y=1-2*(i+.5)/count;
    const radius=Math.sqrt(1-y*y);
    const angle=i*2.399963;
    const size=i%13===0 ? .93 : .25+(i%7)*.047;
    vertices.push(.89*radius*Math.cos(angle), .89*y, .89*radius*Math.sin(angle),size);
  }
  return vertices;
}

// Each strand is a continuous loop on a rippled spherical surface.
function filaments(count, inner) {
  const vertices=[];
  const steps=144;
  for(let i=0;i<count;i++){
    const angle=i*2.399963;
    const tilt=Math.acos(1-2*(i+.5)/count);
    for(let j=0;j<=steps;j++){
      const t=TAU*j/steps;
      const radius=inner ? .31+.052*Math.sin(5*t+angle) : .88+.032*Math.sin(t*3+angle);
      const x=radius*Math.cos(t);
      const y=radius*Math.sin(t);
      const brightness=(inner ? .18:.078)*(.8+.65*Math.sin(4*t+angle));
      const vertex=[x*Math.cos(angle)-y*Math.cos(tilt)*Math.sin(angle),
        y*Math.sin(tilt),x*Math.sin(angle)+y*Math.cos(tilt)*Math.cos(angle),brightness];
      if(j>0) vertices.push(...vertex);
      if(j<steps) vertices.push(...vertex);
    }
  }
  return vertices;
}

function orbit(radius) {
  const vertices=[];
  const steps=480;
  for(let i=0;i<steps;i++){
    const t=TAU*i/steps;
    const next=TAU*(i+1)/steps;
    const point=(r,a,brightness)=>vertices.push(r*Math.cos(a),r*Math.sin(a),0,brightness);
    for(const offset of [0,.031,.096]){
      if(offset && i%80>52) continue;
      const intensity=offset ? .26:.72;
      point(radius+offset,t,intensity);
      point(radius+offset,next,intensity);
    }
    if(i%2===0){
      point(radius+.037,t,.65);
      point(radius+(i%20===0 ? .135:.077),t,.5);
    }
    if(i%120<14){
      point(radius-.024,t,.95);
      point(radius,t,.95);
    }
  }
  return vertices;
}
export default function MovisCore({
  state = 'standby',
  compact = false
}) {
  const canvas = useRef(null),
    stateRef = useRef(state);
  stateRef.current = state;
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    if (fallback) {
      const target = canvas.current;
      const retry = () => setFallback(false);
      target.addEventListener('webglcontextrestored', retry);
      return () => target.removeEventListener('webglcontextrestored', retry);
    }
    const el = canvas.current,
      gl = el?.getContext('webgl', {
        alpha: true,
        antialias: true,
        powerPreference: 'low-power'
      });
    if (!gl) {
      setFallback(true);
      return;
    }
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame,
      visible = true,
      disposed = false,
      last = 0, phase = 0;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error('shader');
      return s;
    };
    let program, vs, fs;
    try {
      vs = compile(gl.VERTEX_SHADER, VERTEX);
      fs = compile(gl.FRAGMENT_SHADER, FRAGMENT);
      program = gl.createProgram();
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('program');
    } catch {
      setFallback(true);
      return;
    }
    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    const p = gl.getAttribLocation(program, 'position'),
      g = gl.getAttribLocation(program, 'glow');
    const u = Object.fromEntries(['time', 'group', 'aspect', 'pixelRatio', 'energy', 'points', 'tint'].map(k => [k, gl.getUniformLocation(program, k)]));
    const small = compact || window.innerWidth < 600;
    const groups = [
      { a: pointShell(small ? 2600 : 10500), group: 0, points: true },
      { a: filaments(small ? 22 : 65, false), group: 0 },
      { a: filaments(small ? 18 : 42, true), group: 4 },
      ...[1.07, 1.32, 1.47].map((radius, i) => ({a: orbit(radius), group:i+1})),
    ].map(item => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(item.a), gl.STATIC_DRAW);
      return {
        ...item,
        b,
        count: item.a.length / 4
      };
    });
    function draw(now = 0) {
      if (disposed || gl.isContextLost()) return;
      if (visible && !document.hidden && (shouldReduceMotion() || now - last > 1000 / 30)) {
        const elapsed = Math.min(80, now - last);
        last = now;
        phase += elapsed * (stateRef.current === 'thinking' ? .00165 : .001);
        const dpr = Math.min(devicePixelRatio || 1, 1.75),
          w = Math.round(el.clientWidth * dpr),
          h = Math.round(el.clientHeight * dpr);
        if (w && h) {
          if (el.width !== w || el.height !== h) {
            el.width = w;
            el.height = h;
            gl.viewport(0, 0, w, h);
          }
          gl.clear(gl.COLOR_BUFFER_BIT);
          const busy = stateRef.current === 'thinking',
            review = stateRef.current === 'review';
          gl.uniform1f(u.time, phase);
          gl.uniform1f(u.aspect, w / h);
          gl.uniform1f(u.pixelRatio, dpr);
          gl.uniform1f(u.energy, busy ? .8 : 0);
          gl.uniform3f(u.tint, review ? .95 : .16, review ? .66 : .87, review ? .3 : 1.);
          for (const item of groups) {
            gl.bindBuffer(gl.ARRAY_BUFFER, item.b);
            gl.enableVertexAttribArray(p);
            gl.vertexAttribPointer(p, 3, gl.FLOAT, false, 16, 0);
            gl.enableVertexAttribArray(g);
            gl.vertexAttribPointer(g, 1, gl.FLOAT, false, 16, 12);
            gl.uniform1f(u.group, item.group);
            gl.uniform1f(u.points, item.points ? 1 : 0);
            gl.drawArrays(item.points ? gl.POINTS : gl.LINES, 0, item.count);
          }
        }
      }
      if (!shouldReduceMotion() && visible && !document.hidden) frame = requestAnimationFrame(draw);
    }
    const restart = () => {
      cancelAnimationFrame(frame);
      draw(performance.now());
    };
    const observer = new IntersectionObserver(entries => {
      visible = entries[0].isIntersecting;
      restart();
    });
    observer.observe(el);
    const resize = new ResizeObserver(restart);
    resize.observe(el);
    document.addEventListener('visibilitychange', restart);
    const lost = e => {
      e.preventDefault();
      setFallback(true);
      cancelAnimationFrame(frame);
    };
    reducedMotion.addEventListener('change', restart);
    el.addEventListener('webglcontextlost', lost);
    restart();
    return () => {
      reducedMotion.removeEventListener('change', restart);
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      document.removeEventListener('visibilitychange', restart);
      el.removeEventListener('webglcontextlost', lost);
      groups.forEach(i => gl.deleteBuffer(i.b));
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [fallback]);
  return <div className={`movis-core ${compact ? 'is-compact' : ''} state-${state}`} aria-hidden="true">
    <div className="movis-core-halo" /><div className="movis-core-orbit" /><div className="movis-core-axis" />
    <canvas ref={canvas} className={fallback ? 'is-unavailable' : ''} />
    {fallback && <JarvisDotSphere pointCount={compact ? 64 : 460} size={800} mode={state} />}
    <div className="movis-core-heart"><span /><i /></div>
    {!compact && <div className="movis-dial" />}
  </div>;
}
