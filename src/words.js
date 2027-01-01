// Locks a freq to five random words, for someone who doesn't have a call sign yet.
// The words make a key pair, so what goes on air is an ordinary packet and the station can't tell.
import { SLOT_SECONDS, keysFromSeed } from './crypto.js';
import { dayAt } from './day-keys.js';
import { derive } from './vault.js';

export const WORD_COUNT = 5;

export function newWords() {
  const picks = crypto.getRandomValues(new Uint16Array(WORD_COUNT));
  return Array.from(picks, (n) => WORDS[n % WORDS.length]).join(' '); // 2,048 words, so this favors none of them
}

// Returns { words }, or { problem } saying what to fix. People hear these over the phone, so capitals, commas and line breaks don't matter.
export function readWords(typed) {
  const words = String(typed).slice(0, 300).toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const wrong = words.find((w) => !WORDS.includes(w));
  if (words.length > WORD_COUNT) return { problem: `That's ${words.length} words. ColdFreq only ever uses ${WORD_COUNT}. If this is a wallet's recovery phrase, don't type it here or anywhere else.` };
  if (wrong) return { problem: `ColdFreq doesn't use the word "${wrong}". Check the spelling.` };
  if (words.length < WORD_COUNT) return { problem: `Type all ${WORD_COUNT} words, in order.` };
  return { words: words.join(' ') };
}

// Everyone has every packet, so anyone can guess at words for as long as they like. Five words are 55 bits, and scrypt makes each guess slow.
// Whoever is reading has nothing but the words, so the salt can't be random. With no day, one guess tests every freq ever sent this way.
// With the UTC day it was sent, one guess only tests that day's.
// shortcut: freqs are still sent without the day, since an older extension couldn't open them. Send with it once the stores have a version that reads both.
export const wordKeys = async (words, day) => keysFromSeed(await derive(words, new TextEncoder().encode(day === undefined ? 'coldfreq words v1' : `coldfreq words v2 ${day}`)));

// A freq can air the day after it was sent, since it waits in the queue. Even a full queue takes an hour or two, but they air in random order, so allow more.
const LONGEST_WAIT = 6 * 3600 / SLOT_SECONDS;
const dayOf = (slot) => dayAt(slot * SLOT_SECONDS * 1000);

// Returns a function that gives the secret keys a freq in some slot could be locked to. Each is slow to make, so it keeps the ones it has.
export function wordReader(words) {
  const made = new Map();
  return async (slot) => {
    const keys = [];
    for (const day of new Set([undefined, dayOf(slot - LONGEST_WAIT), dayOf(slot)])) {
      if (!made.has(day)) made.set(day, (await wordKeys(words, day)).secretKey);
      keys.push(made.get(day));
    }
    return keys;
  };
}

// Changing this list breaks the words people have already been given. No two are one typo apart.
export const WORDS = `
  abbey ability absorb academy accent accident accordion achieve acorn acrobat across active actor address admiral adobe adult advance adventure affair
  afford afternoon agenda agent agile ahead airline airplane airport alarm album alcove alert algebra alien alligator almanac almond alphabet alpine
  always amazing amber ambulance amount anatomy anchor ancient android animal ankle annual answer antenna anthem antique anvil apartment appetite
  applause apple apricot april apron aquarium arcade arch arctic arena argue armadillo armchair armor around arrange artist ash aspen asteroid astronaut
  athlete atlantic atlas atom attach attic auction audience august author autumn avalanche avenue aviator avocado awake award axis axle baboon baby
  backpack badger bagel bakery balance balcony ballet balloon ballpark bamboo banana bandage banjo banner barbecue barber barefoot bargain baritone
  barley barn barrel bashful basil basket bathtub battery beachball beacon beagle beak beard beaver bedrock bedroom beehive beekeeper beetle begin
  belief believe below belt bench beyond bicycle bingo birch birthday biscuit bishop bison blackbird blanch blank blanket blaze blender blizzard blossom
  blouse blueprint bluff boardwalk boat bobcat bodyguard bonfire bonnet bonus book boomerang boost borrow botany bottle bottom bounce boutique bowling
  bowtie box boxer boyhood bracelet bracket brain bramble brass brave bread breakfast breeze brick bridge brilliant broadcast bronco bronze broom
  brother brown browser brunch brush bubble bucket buckle buddy budget buffalo buffet bugle builder bulb bulldog bumblebee bumper bundle bungalow bunker
  burger burlap burrito business busy butcher butter button buzzard cabbage cabin cable cactus cadet cafe calcium calendar camel camera camp camping
  campus canal canary candid candle candy cannon canoe canteen capsule captain caption caramel caravan carbon cardinal cargo caribou carnival carousel
  carpenter carpet carriage carrot cartoon cartwheel carve cascade cashew cashmere cassette castle casual catapult catfish cathedral cauldron cavern
  cedar ceiling celebrate celery cement census centaur center century ceramic certain chain chalk challenge chamber champion chance channel chapel
  chapter charcoal chariot charity charm checkers cheddar cheerful cheese cheetah chemist cherry chess chestnut chicken chief chimney china chipmunk
  chisel chocolate choice chorus chowder cinder cinema cinnamon circle circus citizen citrus city clam clarinet classic classroom clearing clever client
  cliff climate clinic clipper cloak closet cloth cloud clown club cluster coach coal coaster cobalt cobbler cobra cockpit cocoa coconut coffee collar
  college colony column combine comet comfort command common compact company compass compost computer concert condition condor cone confetti connect
  control cookbook cookie copper copy corduroy cork cornbread corner corridor cosmic costume cottage cotton cougar counter country coupon courage
  courtyard cousin cowboy coyote crab crackle cradle cranberry crane crater crayon cream creature crescent cricket crimson crisp crocodile crop crossbow
  crossing crumb crunchy crust crystal cube cuckoo cucumber culture cupboard cupcake curry cushion custard customer cyclone cypress daffodil daisy dance
  dandelion daring darkness dart dashboard database daughter dawn daybreak daylight decade decimal decorate deep degree delight deliver delta demand
  denim dentist deposit depot deputy describe design desk detail detective detour develop dial diamond diesel diet digital dilemma dinner dinosaur
  diplomat direct disco dish display distant district ditch divide dizzy dock doctor doghouse dollhouse dolphin domain domino donkey doorbell doorway
  double dove download downtown dragon drama drawer dresser drift drill driver drizzle drum dryer duchess duckling dugout dumpling dune dungeon duplex
  durable dust duty dynamo early earring earth eastern easy echo eclipse economy editor effort eggplant eggshell elastic elbow electric elegance elegant
  element elephant elevator eleven elf embassy embrace emerald emotion emperor empire employ empty enamel enchant encore endless energy engine enjoy
  enormous entire entrance envelope episode equal equator eraser errand escape escort espresso essay estate eternal evening evergreen evidence exact
  example exchange excite exercise exhibit exit exotic expand expert explain explorer express extra extreme eyebrow fabric factory fairway faith falcon
  family famous fancy fantastic farewell farmer farmhouse fashion fastball faucet favorite fearless feather feature february federal fence fern ferry
  festival fever fiction fiddle field fiesta fig figure film filter final finger finish firefly fireplace firewood firework fisherman flag flame
  flamingo flannel flash flavor fleece flexible flicker flint float flood florida florist flourish fluffy fluid flute flutter foam focus folder follow
  football foothill footprint forest forever forget formal formula fortress fortune forward fossil foundry fountain fragile freckle freedom freezer
  freight frequent fresh friend frisbee frog frontier frost frozen fruit fudge fugitive function funnel funny furnace furniture future fuzzy gadget
  galaxy gallery gallon garage garden gargoyle garlic garnet gate gather gazebo gazelle gecko gelatin gemstone general generous genius gentle geology
  gesture geyser ghost giant gibbon gift giraffe glacier glass glider glimmer glitter globe gloomy glory glue goalie goblet goblin golden goldfish golf
  gondola goose gopher gospel gourmet govern grace gradual graduate grammar grandma granite graph grateful gratitude gravel gravity gravy green grid
  griffin grizzly grocery groove grounded group growth guard guava guide guitar gumbo gusty gymnasium gymnast gypsum habit hacksaw haddock hallway
  hamlet hammer hammock hamster handbag handball handshake happy harbor harmony harness harp harvest hat hatchet haven hawk haystack hazel headband
  headlight headline healthy heater heavy hedge helium helmet helpful herald herb heritage heron hibiscus hickory hidden highway hiker hill hippo
  history hockey holiday holly homemade homework honest honey hood horizon hornet horseback horseshoe hotel hound hourglass house hover hubcap huddle
  huge humble hummus hunter hurricane husky hybrid hydrant hyena ice iceberg icicle icon idea identity igloo ignite iguana illusion image imagine impact
  impulse include income index indigo indoor infinite inflate inform inkwell inning innocent inquiry insect inside inspire instant instinct intense
  interview invent invite iris ironwood island isolate italy item ivory ivy jacket jaguar jam janitor january jasmine javelin jawbone jazz jelly jersey
  jester jetty jigsaw jingle jogger joke journal journey jovial joyful jubilee juggler juice jukebox july jump junior juniper jupiter jurassic justice
  kangaroo karate kayak kebab kennel kerosene ketchup kettle keyboard keyhole keynote kickball kimono kindle king kingdom kiosk kitchen kite kitten kiwi
  knapsack kneecap knife knuckle koala krypton label lacquer ladder ladle lady lagoon lakeside lamb landmark landscape language lantern laptop large
  lasagna laser lasso latch launch laundry lava lavender lavish lawyer leader leaf learn lecture legacy legal legend leisure lemon lemur lentil leopard
  letter lettuce level liberty library lifeboat lifeguard lightning lilac lily limerick limestone limit limousine linen lion lipstick liquid listen
  little lizard llama lobster local locket lodge log logic lollipop london lonely lookout lotus lounge lucky luggage lullaby luminous lunar luxury lyric
  macaroni macaw machine magazine magenta magic magnet magnolia magpie mahogany mailbox mainland majestic major mammal mammoth manager manatee mandarin
  mandolin mango mansion manual maple marathon marble margin marigold marina market marmalade marsh marvel mascot mason matador matchbox material matrix
  mattock mattress maverick maximum meadow measure mechanic mechanism medallion medical medium meerkat mellow melody melon member memory mention mentor
  menu merchant mercury mermaid meteor method metro midday midnight migrate milk millet million mineral minister minivan minnow mint miracle mirror
  mischief mission mistake mitigate mixer mobile model modern modest molasses molecule moment monarch monday mongoose monitor monorail monster month
  monument moon mop mosaic mother motor motto movie mud muffin muffler mulberry multiple mural museum mushroom music mustang mutual myself mystery
  napkin narrate narrow nation native nature navigate navy nebula necklace nectar needle neighbor neon nephew neptune nervous nest network neutral
  neutron newborn newspaper nickel nightfall nimble nitrogen noble nocturnal nomad nonsense noodle north nostril notable notebook notice nougat novel
  november nugget number nursery nutmeg nylon oak oasis oatcake oatmeal obelisk oboe observe obtain obvious occasion ocean octagon october octopus offer
  office official oilcan olive olympic onion onward onyx opal open opera opinion opossum opposite optical optimist option oracle orange orbit orchard
  orchestra orchid ordinary oregano oregon organ origami original ornament ostrich otherwise otter outback outcome outdoor outfit outlaw outline outpost
  output outside overcoat overlook overnight owl owner oxcart oxygen oyster ozone pacemaker pacific package paddle padlock pageant pagoda paint palace
  palette palm pamphlet pancake panda panel panorama panther pantry papaya paper paprika parachute parade paradise paragraph parallel parasol parcel
  parent parka parking parlor parsley parsnip particle partner passenger passport pasta patience patio patriot patrol pattern pavement pavilion payment
  peaceful peach peacock peanut pebble pecan pedestal pelican pencil pendant penguin peninsula penny pension pepper percent perfect perfume petunia
  phantom phoenix photo physics piano pickle picnic picture pigeon pilaf pilgrim pillow pilot pinball pineapple pinecone pink pinwheel pioneer pipe
  pirate pistachio pitcher pizza placid planet plankton plaster platform platinum plaza plentiful plumber pluto plywood podium poet poetry polar police
  polish politics polka pollen polo poncho pond popcorn poppy popular porch portable portion portrait positive postcard poster potato pottery poultry
  powder powerful practice prairie precise predict prepare preserve president prestige pretzel prevent primary prince priority prism private prize
  problem professor program progress promise propeller proper protect protein proton proud provide public publish pudding pulley pumpkin punctual puppet
  purple purpose pursuit puzzle pyramid python quail quality quarry quarter quartz queen question quick quill quiver quiz quota quotient rabbit radar
  radiant radiator radio radish raft ragtime railroad railway rainbow raincoat raisin rally ranch random ranger rapid rapture rare raspberry rattle
  razor reason receive recipe recliner recover recycle reduce reef referee refresh refund region regular reindeer relax release relic relish remark
  remember remind remote renew repair repeat replica report reptile republic request rescue resource respect restful result retreat return reveal review
  revolve reward rhino rhubarb rigid ripple rival roadside robin robot robust rockslide rodeo romance romantic rooster rope rosemary rotate rowboat
  royal rubber rudder rug rugby runner runway russet rustic safari saffron saga sailboat salad salami salmon salsa salt salute sample sanctuary sandal
  sandbox sandstone sandwich sapphire sardine satellite satin satisfy saturday saucer sauna sausage saxophone scallop scanner scarecrow scarf scenic
  schedule scholar school science scissors scooter scorpion scout scratch screen scribble scrimmage scroll sculptor seagull seahorse search seashell
  seaweed select seminar senator senior sentence separate september sequence sequoia serene service sesame session seven seventy several shadow shaggy
  shallow shampoo shamrock shark sheep shelf shelter shepherd sheriff shield shimmer ship shirt shoelace shore shoulder shovel shower shrimp shutter
  shuttle sidewalk signal silent silicon silver similar sincere siren sister sitcom situation sixteen skate skeleton sketch ski skillet skipper skunk
  skylight skyline sled sleeve slingshot slogan slope slow smile smoke smooth snail snake snapshot sneaker snowball snowflake snowman soap soccer social
  society soda soft solid sonar sonic soprano sorbet sourdough south souvenir space spacious spaghetti spaniel sparkle sparrow spatula spear special
  spectrum spending sphere spherical spider spinach spiral spirit splash sponge spoon sport spotlight spring sprinkle spruce square squash squeeze squid
  squirrel stable stadium staircase stallion stamp standard stapler star statue steady steamboat stencil stereo stick sticker stone stool stopwatch
  storage stork stranger strategy stream street stretch stripe strong structure stubborn student studio sturdy subject submarine suburb subway succeed
  sudden suffix sugar suggest suitcase sulfur sultan summer summit sundial sunflower sunlight sunrise sunset superb supper support surf surface surprise
  sushi swan sweater swift swing switch symphony syrup system tablet taco tadpole tailor talent talisman tandem tangerine tank tape target tartan taxi
  teacher teammate teapot teaspoon technique telegram telephone telescope temper temple tempo tender tennis tent terrace terrain terrier testify
  textbook textile texture thankful thermal thermos thicket thimble thirteen thistle thorn thousand thread thrifty thriller throttle thumb thunder
  thursday tiara tidal tiger timber tinsel tiny tiramisu tissue titan toast toboggan together tomato tomorrow toolbox topaz topic topsoil tornado
  tortoise total toucan touchdown tourist towel township tractor trademark tradition traffic training transfer transit translate transport trapeze
  traveler treadmill treasure tree tremble trestle triangle tribe tribute tricycle trident trigger trinket triple trolley trombone trophy tropical
  trouble trout truck truffle trumpet truth tuba tuesday tugboat tulip tundra tunic turban turbine turkey turnip turnpike turquoise turtle tutor tuxedo
  twelve twenty twig twilight twinkle twist typhoon typical typist ukulele ultimate umbrella uncle under unfold unicorn uniform unify unique universal
  universe unlock unwind update upgrade uplift upright upstairs urgent useful usher utensil utopia vacation vagabond valiant valid valley value vanilla
  vanish vapor variety vase vector vegetable vehicle velocity velvet vendor venom venture venus veranda verdict verse vertical vessel veteran viaduct
  vibrant vicinity victory video viking village vine vinegar vintage vinyl violet violin viper virtual visible vision visitor visual vitamin vivid
  volcano volume volunteer voyage waffle wagon wallaby wallpaper walnut walrus waltz wardrobe warehouse warm warrior wasabi washer wasp water waxwing
  weasel wednesday weekend welcome welder wharf wheat wheel whimsical whirlpool whisper white wholesale wicker widget wigwam wild wildcat winch windmill
  window wingspan winter wire wisdom wishbone withdraw witness wolverine wombat wonder wooden woodland wool workshop wrangler wreath wrench wrinkle
  wrist writer yacht yardstick yearbook yeoman yesterday young yucca zebra zen zephyr zeppelin zigzag zinc zinnia zipper zodiac zoo
`.trim().split(/\s+/);
