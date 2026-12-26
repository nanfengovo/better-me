/** Fixed sampling clock. Logical position is expressed in samples, not in
 * renderer frames. Rendering can skip to the latest calculated sample if the
 * event loop is delayed; it never schedules a burst of catch-up operations. */
export type SampleClock={
  originMs:number;
  position:number;
  speed:number;
  periodMs:number;
  lastCursor:number;
};

export function startSampleClock(now:number,cursor:number,speed:number,periodMs:number):SampleClock{
  return {originMs:now,position:cursor,speed,periodMs,lastCursor:cursor};
}

export function samplePosition(clock:SampleClock,now:number):number{
  return clock.position+Math.max(0,now-clock.originMs)*clock.speed/clock.periodMs;
}

export function respeedSampleClock(clock:SampleClock,now:number,speed:number):SampleClock{
  return {...clock,position:samplePosition(clock,now),originMs:now,speed};
}

export function sampleAt(clock:SampleClock,now:number,steps:number):number{
  return Math.min(steps,Math.max(clock.lastCursor,Math.floor(samplePosition(clock,now)+1e-8)));
}

export function timeToNextSample(clock:SampleClock,now:number):number{
  // Cap scheduling to approximately one display frame; faster mathematical
  // samples remain calculable on demand and are not rendered as backlog.
  return Math.max(16,Math.ceil((clock.lastCursor+1-samplePosition(clock,now))*clock.periodMs/clock.speed));
}
