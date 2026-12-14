// Only the renderer uses these slot keys. The two swatches
// on each eye control the dark upper iris and the refracted lower crescent.
export const cast=[
 {key:'codex',accent:0x7ce7cd,eye:[0x168b87,0x86ffe4],ink:0x103a41,tempo:.94,hand:0,turn:.085,tilt:-.042,
  },
 {key:'gemini',accent:0xd6acff,eye:[0x31858d,0xadf9f4],ink:0x7e4254,tempo:1.18,hand:1,turn:-.11,tilt:.11,
  },
 {key:'deepseek',accent:0x59ceff,eye:[0xbe6322,0xffdd68],ink:0x556386,tempo:1,hand:0,turn:.125,tilt:.068,
  },
 {key:'claude',accent:0xffb786,eye:[0xbb416f,0xffb1bb],ink:0x45214b,tempo:.88,hand:1,turn:-.09,tilt:-.07,
  },
 {key:'kimi',accent:0xf7bccf,eye:[0x48894c,0xbdf69a],ink:0x623541,tempo:1.08,hand:0,turn:.088,tilt:.13,
  },
 {key:'qwen',accent:0xabbaff,eye:[0x905ac9,0xe9bdf9],ink:0x4a203b,tempo:.97,hand:1,turn:-.1,tilt:-.094,
  }
]
export function partKey(id,kind){return id===2?kind:cast[id].key+'-'+kind}
