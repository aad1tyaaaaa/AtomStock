// The sign-in backdrop: an organic, lit, gradient-filled blob, as one WebGL fragment shader.
// A plain-GLSL port of the "Blob" texture: a disc whose radius wobbles (four wave layers), thresholded into a soft
// disc, lit as a puffy dome, filled with a drifting gradient (two drift layers over a 3x finer domain).
// A wave term is the product of sin(x*kx + y*ky + t*kt) over its waves; a layer is the sum of its terms.

const VERTEX = `attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`

const FRAGMENT = `precision highp float;
uniform vec2 res;uniform float time;
const float SIZE=.36,DEFORMATION=.5,SOFTNESS=.5,HIGHLIGHT=.5,SPEED=.5,SEED=1.;
const vec2 CENTER=vec2(.5,.5);
const vec3 LIGHT=vec3(.3,-.3,.4); // y points down the screen, like the source
float w(vec2 p,float t,vec3 k){return sin(p.x*k.x+p.y*k.y+t*k.z);}
vec3 lin(vec3 c){return pow(c,vec3(2.2));}
// brand stops, mixed in linear light: lilac -> magenta -> coral -> gold
vec3 stops(float k){
  vec3 a=lin(vec3(.714,.678,1.)),b=lin(vec3(1.,.208,.89)),c=lin(vec3(1.,.306,.322)),d=lin(vec3(1.,.725,.137));
  k=clamp(k,0.,1.)*3.;
  return k<1.?mix(a,b,k):k<2.?mix(b,c,k-1.):mix(c,d,k-2.);
}
void main(){
  float aspect=res.x/res.y;
  float size=min(SIZE,.68*aspect); // portrait phones: keep the blob inside the screen width
  float t=time*SPEED+SEED;
  vec2 delta=vec2(gl_FragCoord.x-CENTER.x*res.x,(res.y-gl_FragCoord.y)-CENTER.y*res.y)/res.y;
  float dist=length(delta);
  vec2 p=delta;
  // radius: base size + the wobble stack
  float wobble=.15*(w(p,t,vec3(3.2,0.,.8))*w(p,t,vec3(0.,2.8,.6))+w(p,t,vec3(4.8,-3.6,-.4)))
              +.12*(w(p,t,vec3(5.6,0.,-.5))*w(p,t,vec3(0.,4.4,.7)))
              +.10*(w(p,t,vec3(7.2,6.4,.3))+w(p,t,vec3(2.4,0.,-.9)))
              +.04*(w(p,t,vec3(8.8,0.,.2))*w(p,t,vec3(0.,7.6,-.8)));
  float radius=size+wobble*DEFORMATION*(size/.5);
  // coverage: a soft band around the radius, shaped by a curve
  float width=SOFTNESS*.3*(size/.5),curve=SOFTNESS*2.+.5;
  float mask=pow(smoothstep(0.,1.,clamp((radius-dist)/width+.5,0.,1.)),curve);
  // highlight: light a puffy dome, lifted toward the rim
  vec3 normal=normalize(vec3(delta,sqrt(max(radius*radius-dist*dist,0.))));
  float specular=pow(max(dot(normal,normalize(LIGHT)),0.),32.);
  float highlight=specular*(smoothstep(0.,radius,dist)*.5+.5)*HIGHLIGHT*mask;
  // fill: two drifting layers pick a point along the gradient
  vec2 f=p*3.;
  float driftA=(w(f,t,vec3(1.,0.,.4))*w(f,t,vec3(0.,1.,.3))+w(f,t,vec3(.7,.8,.2)))*.5+.5;
  float driftB=(w(f,t,vec3(1.3,0.,-.5))*w(f,t,vec3(0.,1.1,.6))+w(f,t,vec3(.5,-.6,.3)))*.5+.5;
  vec3 fill=stops(smoothstep(.1,.9,driftA*.6+driftB*.4));
  vec3 color=fill+lin(vec3(1.,.882,.102))*highlight;
  // over the night background, back to sRGB
  gl_FragColor=vec4(pow(color*mask,vec3(1./2.2)),1.);
}`

// Starts the backdrop on `canvas`; returns a stop function. No WebGL: does nothing, the CSS background shows.
export function startBlob(canvas: HTMLCanvasElement): () => void {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' })
  if (!gl) return () => {}
  const program = gl.createProgram()!
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('blob shader:', gl.getShaderInfoLog(shader))
      return () => {}
    }
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW) // one full-screen triangle
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  const res = gl.getUniformLocation(program, 'res')
  const time = gl.getUniformLocation(program, 'time')

  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const started = performance.now()
  let raf = 0
  const frame = (now: number) => {
    const dpr = Math.min(devicePixelRatio || 1, 1.5) // soft shapes: no need for full retina resolution
    const width = Math.round(canvas.clientWidth * dpr)
    const height = Math.round(canvas.clientHeight * dpr)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
      gl.viewport(0, 0, width, height)
    }
    gl.uniform2f(res, width, height)
    gl.uniform1f(time, reduced.matches ? 0 : (now - started) / 1000)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    canvas.dataset.ready = ''
    if (!reduced.matches) raf = requestAnimationFrame(frame)
  }
  const redraw = () => {
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(frame)
  }
  redraw()
  addEventListener('resize', redraw) // reduced motion draws one frame, so redraw it at the new size
  reduced.addEventListener('change', redraw)
  // No loseContext() here: a remount (React StrictMode) gets the same canvas back and needs a live context.
  return () => {
    cancelAnimationFrame(raf)
    removeEventListener('resize', redraw)
    reduced.removeEventListener('change', redraw)
  }
}
