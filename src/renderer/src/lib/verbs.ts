/** Claude Code's spinner verbs: while a turn runs, and once it is done. From deepakness.com/raw/claude-spinner-verbs. */
const VERBS: readonly (readonly [running: string, done: string])[] = [
  ["Accomplishing", "Accomplished"], ["Actioning", "Actioned"], ["Actualizing", "Actualized"], ["Architecting", "Architected"],
  ["Baking", "Baked"], ["Beaming", "Beamed"], ["Beboppin'", "Bebopped"], ["Befuddling", "Befuddled"],
  ["Billowing", "Billowed"], ["Blanching", "Blanched"], ["Bloviating", "Bloviated"], ["Boogieing", "Boogieed"],
  ["Boondoggling", "Boondoggled"], ["Booping", "Booped"], ["Bootstrapping", "Bootstrapped"], ["Brewing", "Brewed"],
  ["Bunning", "Bunned"], ["Burrowing", "Burrowed"], ["Calculating", "Calculated"], ["Canoodling", "Canoodled"],
  ["Caramelizing", "Caramelized"], ["Cascading", "Cascaded"], ["Catapulting", "Catapulted"], ["Cerebrating", "Cerebrated"],
  ["Channeling", "Channeled"], ["Channelling", "Channelled"], ["Choreographing", "Choreographed"], ["Churning", "Churned"],
  ["Clauding", "Clauded"], ["Coalescing", "Coalesced"], ["Cogitating", "Cogitated"], ["Combobulating", "Combobulated"],
  ["Composing", "Composed"], ["Computing", "Computed"], ["Concocting", "Concocted"], ["Considering", "Considered"],
  ["Contemplating", "Contemplated"], ["Cooking", "Cooked"], ["Crafting", "Crafted"], ["Creating", "Created"],
  ["Crunching", "Crunched"], ["Crystallizing", "Crystallized"], ["Cultivating", "Cultivated"], ["Deciphering", "Deciphered"],
  ["Deliberating", "Deliberated"], ["Determining", "Determined"], ["Dilly-dallying", "Dilly-dallied"], ["Discombobulating", "Discombobulated"],
  ["Doing", "Did"], ["Doodling", "Doodled"], ["Drizzling", "Drizzled"], ["Ebbing", "Ebbed"],
  ["Effecting", "Effected"], ["Elucidating", "Elucidated"], ["Embellishing", "Embellished"], ["Enchanting", "Enchanted"],
  ["Envisioning", "Envisioned"], ["Evaporating", "Evaporated"], ["Fermenting", "Fermented"], ["Fiddle-faddling", "Fiddle-faddled"],
  ["Finagling", "Finagled"], ["Flambéing", "Flambéed"], ["Flibbertigibbeting", "Flibbertigibbeted"], ["Flowing", "Flowed"],
  ["Flummoxing", "Flummoxed"], ["Fluttering", "Fluttered"], ["Forging", "Forged"], ["Forming", "Formed"],
  ["Frolicking", "Frolicked"], ["Frosting", "Frosted"], ["Gallivanting", "Gallivanted"], ["Galloping", "Galloped"],
  ["Garnishing", "Garnished"], ["Generating", "Generated"], ["Gesticulating", "Gesticulated"], ["Germinating", "Germinated"],
  ["Gitifying", "Gitified"], ["Grooving", "Grooved"], ["Gusting", "Gusted"], ["Harmonizing", "Harmonized"],
  ["Hashing", "Hashed"], ["Hatching", "Hatched"], ["Herding", "Herded"], ["Honking", "Honked"],
  ["Hullaballooing", "Hullaballooed"], ["Hyperspacing", "Hyperspaced"], ["Ideating", "Ideated"], ["Imagining", "Imagined"],
  ["Improvising", "Improvised"], ["Incubating", "Incubated"], ["Inferring", "Inferred"], ["Infusing", "Infused"],
  ["Ionizing", "Ionized"], ["Jitterbugging", "Jitterbugged"], ["Julienning", "Julienned"], ["Kneading", "Kneaded"],
  ["Leavening", "Leavened"], ["Levitating", "Levitated"], ["Lollygagging", "Lollygagged"], ["Manifesting", "Manifested"],
  ["Marinating", "Marinated"], ["Meandering", "Meandered"], ["Metamorphosing", "Metamorphosed"], ["Misting", "Misted"],
  ["Moonwalking", "Moonwalked"], ["Moseying", "Moseyed"], ["Mulling", "Mulled"], ["Mustering", "Mustered"],
  ["Musing", "Mused"], ["Nebulizing", "Nebulized"], ["Nesting", "Nested"], ["Newspapering", "Newspapered"],
  ["Noodling", "Noodled"], ["Nucleating", "Nucleated"], ["Orbiting", "Orbited"], ["Orchestrating", "Orchestrated"],
  ["Osmosing", "Osmosed"], ["Perambulating", "Perambulated"], ["Percolating", "Percolated"], ["Perusing", "Perused"],
  ["Philosophising", "Philosophised"], ["Photosynthesizing", "Photosynthesized"], ["Pollinating", "Pollinated"], ["Pondering", "Pondered"],
  ["Pontificating", "Pontificated"], ["Pouncing", "Pounced"], ["Precipitating", "Precipitated"], ["Prestidigitating", "Prestidigitated"],
  ["Processing", "Processed"], ["Proofing", "Proofed"], ["Propagating", "Propagated"], ["Puttering", "Puttered"],
  ["Puzzling", "Puzzled"], ["Quantumizing", "Quantumized"], ["Razzle-dazzling", "Razzle-dazzled"], ["Razzmatazzing", "Razzmatazzed"],
  ["Recombobulating", "Recombobulated"], ["Reticulating", "Reticulated"], ["Roosting", "Roosted"], ["Ruminating", "Ruminated"],
  ["Sautéing", "Sautéed"], ["Scampering", "Scampered"], ["Schlepping", "Schlepped"], ["Scurrying", "Scurried"],
  ["Seasoning", "Seasoned"], ["Shenaniganing", "Shenaniganed"], ["Shimmying", "Shimmied"], ["Simmering", "Simmered"],
  ["Skedaddling", "Skedaddled"], ["Sketching", "Sketched"], ["Slithering", "Slithered"], ["Smooshing", "Smooshed"],
  ["Sock-hopping", "Sock-hopped"], ["Spelunking", "Spelunked"], ["Spinning", "Spun"], ["Sprouting", "Sprouted"],
  ["Stewing", "Stewed"], ["Sublimating", "Sublimated"], ["Swirling", "Swirled"], ["Swooping", "Swooped"],
  ["Symbioting", "Symbioted"], ["Synthesizing", "Synthesized"], ["Tempering", "Tempered"], ["Thinking", "Thought"],
  ["Thundering", "Thundered"], ["Tinkering", "Tinkered"], ["Tomfoolering", "Tomfoolered"], ["Topsy-turvying", "Topsy-turvied"],
  ["Transfiguring", "Transfigured"], ["Transmuting", "Transmuted"], ["Twisting", "Twisted"], ["Undulating", "Undulated"],
  ["Unfurling", "Unfurled"], ["Unravelling", "Unravelled"], ["Vibing", "Vibed"], ["Waddling", "Waddled"],
  ["Wandering", "Wandered"], ["Warping", "Warped"], ["Whatchamacalliting", "Whatchamacallited"], ["Whirlpooling", "Whirlpooled"],
  ["Whirring", "Whirred"], ["Whisking", "Whisked"], ["Wibbling", "Wibbled"], ["Working", "Worked"],
  ["Wrangling", "Wrangled"], ["Zesting", "Zested"], ["Zigzagging", "Zigzagged"],
]

/** The same turn always gets the same verb, live, finished and after a reload. Pass the turn's prompt id, or its turn-end id. */
export function verbFor(turnId: string): { running: string; done: string } {
  let hash = 0
  for (const char of turnId.replace(/^turn:/, '')) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
  const [running, done] = VERBS[hash % VERBS.length]!
  return { running, done }
}

export const randomVerb = (): string => VERBS[Math.floor(Math.random() * VERBS.length)]![0]
