/* Turns microphone sound into 16 kHz 16-bit chunks of 40 ms. */
class Mic extends AudioWorkletProcessor{
  constructor(){super();this.step=sampleRate/16000;this.need=this.step;this.sum=0;this.n=0;this.out=new Int16Array(640);this.i=0}
  process(inputs){
    const x=inputs[0]&&inputs[0][0];if(!x)return true;
    for(let j=0;j<x.length;j++){
      this.sum+=x[j];this.n++;this.need--;
      if(this.need<=0){
        this.need+=this.step;
        const v=Math.max(-1,Math.min(1,this.sum/this.n));this.sum=0;this.n=0;
        this.out[this.i++]=v*32767;
        if(this.i===640){this.port.postMessage(this.out.buffer,[this.out.buffer]);this.out=new Int16Array(640);this.i=0}
      }
    }
    return true;
  }
}
registerProcessor('mic',Mic);
