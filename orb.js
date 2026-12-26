'use strict';
/* The reactor. app.js sets Orb.state and Orb.level (0..1) and may give Orb.bands (0..255 values). */
const Orb=(()=>{
  const cv=document.getElementById('cv'),c=cv.getContext('2d');
  const calm=matchMedia('(prefers-reduced-motion:reduce)');
  const o={state:'idle',level:0,bands:null};
  const BLUE=[95,224,255],GOLD=[255,191,94],RED=[255,110,90];
  let W,H,D,R,cx,cy,lvl=0,col=[...BLUE],spin=0,last=0,energy=.35;
  const born=performance.now(),N=520,pts=[];
  for(let i=0;i<N;i++){const y=1-2*(i+.5)/N,r=Math.sqrt(1-y*y),a=i*2.399963;pts.push([Math.cos(a)*r,y,Math.sin(a)*r])}
  function size(){D=Math.min(devicePixelRatio||1,2.5);W=innerWidth;H=innerHeight;cv.width=W*D;cv.height=H*D;cx=W/2;cy=H*.4;R=Math.min(W*.42,H*.23)}
  addEventListener('resize',size);size();
  const rgba=a=>`rgba(${col[0]|0},${col[1]|0},${col[2]|0},${a})`;
  const ease=t=>1-Math.pow(1-Math.min(1,Math.max(0,t)),3);
  function arcs(r,w,a,n,gap,rot,k){
    c.lineWidth=w;c.strokeStyle=rgba(a);c.beginPath();
    const s=Math.PI*2/n;
    for(let i=0;i<n*k;i++){const b=rot+i*s;c.moveTo(cx+Math.cos(b)*r,cy+Math.sin(b)*r);c.arc(cx,cy,r,b,b+s*(1-gap))}
    c.stroke();
  }
  function frame(now){
    requestAnimationFrame(frame);
    if(document.hidden)return;
    const dt=Math.min(.05,(now-last)/1000);last=now;
    const s=o.state,t=now/1000,slow=calm.matches?.15:1;
    const want=s==='idle'?.35:s==='speaking'?1:s==='listening'?.7:.85;
    energy+=(want-energy)*dt*4;lvl+=(o.level-lvl)*Math.min(1,dt*16);
    const goal=s==='thinking'||s==='connecting'?GOLD:s==='error'?RED:BLUE;
    for(let i=0;i<3;i++)col[i]+=(goal[i]-col[i])*dt*5;
    spin+=dt*slow*(s==='thinking'||s==='connecting'?2.6:.35+lvl*1.4);
    const boot=calm.matches?9:(now-born)/1000,k1=ease(boot/.9),k2=ease((boot-.25)/1),k3=ease((boot-.5)/1.1),k4=ease((boot-.8)/.9);
    const breathe=1+Math.sin(t*1.5)*.012*slow+lvl*.05;
    c.setTransform(D,0,0,D,0,0);c.globalCompositeOperation='source-over';c.clearRect(0,0,W,H);
    c.globalCompositeOperation='lighter';
    let g=c.createRadialGradient(cx,cy,0,cx,cy,R*2.1);
    g.addColorStop(0,rgba(.2*energy+lvl*.16));g.addColorStop(.5,rgba(.06*energy));g.addColorStop(1,rgba(0));
    c.fillStyle=g;c.fillRect(0,0,W,H);
    /* rings */
    arcs(R,1,.35,1,0,-Math.PI/2,k1);
    if(k1<1){c.lineWidth=1;c.strokeStyle=rgba(.5);c.beginPath();c.arc(cx,cy,R,-Math.PI/2,-Math.PI/2+Math.PI*2*k1);c.stroke()}
    arcs(R*.955,2,.3+energy*.25,120,.72,spin*.12,k1);
    arcs(R*.9,R*.035,.5+energy*.4,3,.34,spin,k2);
    arcs(R*.9,1,.35,1,0,0,k2);
    arcs(R*.83,1.5,.5,8,.5,-spin*1.5,k2);
    arcs(R*.6,R*.018,.35+energy*.4,2,.62,spin*2,k3);
    /* voice bars between the rings */
    const B=96,b=o.bands;c.lineWidth=Math.max(1.4,R*.012);c.strokeStyle=rgba(.35+energy*.45);c.beginPath();
    for(let i=0;i<B;i++){
      const m=i<B/2?i:B-1-i,a=i/B*Math.PI*2+Math.PI/2;
      const v=b?b[2+Math.floor(m*.9)]/255:0,idle=(.5+.5*Math.sin(t*1.7*slow+m*.45))*.07;
      const len=R*(.015+idle*energy+v*.15)*k3,r0=R*.65;
      c.moveTo(cx+Math.cos(a)*r0,cy+Math.sin(a)*r0);c.lineTo(cx+Math.cos(a)*(r0+len),cy+Math.sin(a)*(r0+len));
    }
    c.stroke();
    /* particle core */
    const ry=spin*.7,rx=.35+Math.sin(t*.3*slow)*.2,sy=Math.sin(ry),cyy=Math.cos(ry),sx=Math.sin(rx),cxx=Math.cos(rx),pr=R*.5*breathe*k4;
    for(let i=0;i<N;i++){
      const p=pts[i],w=1+(.05+lvl*.34)*Math.sin(p[0]*4+t*2.3*slow)*Math.cos(p[1]*5-t*1.9*slow);
      const x=p[0]*cyy+p[2]*sy,z0=p[2]*cyy-p[0]*sy,y=p[1]*cxx-z0*sx,z=z0*cxx+p[1]*sx,d=(z+1)/2,q=.7+d*1.5;
      c.fillStyle=rgba((.12+d*.75)*(.5+energy*.5)*k4);
      c.fillRect(cx+x*pr*w-q/2,cy+y*pr*w-q/2,q,q);
    }
    const hr=R*(.2+lvl*.14)*breathe*k4+.01;
    g=c.createRadialGradient(cx,cy,0,cx,cy,hr);
    g.addColorStop(0,`rgba(240,253,255,${.55+energy*.4})`);g.addColorStop(.35,rgba(.55*energy+.15));g.addColorStop(1,rgba(0));
    c.fillStyle=g;c.beginPath();c.arc(cx,cy,hr,0,7);c.fill();
  }
  requestAnimationFrame(frame);
  return o;
})();
