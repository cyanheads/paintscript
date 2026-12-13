/**
 * Kingfisher, first passage. Mix the whole palette. Scrub the far bank into a
 * warm ground, then drag a few upright reeds through it while it's still open.
 */
palette('chalk', '#fff9e9');
palette('yellow', '#ffca27');
palette('vermilion', '#fa491a');
palette('lake', '#9e2024');
palette('earth', '#613421');
palette('ink', '#0a101d');
palette('blue', '#123fa5');
palette('lagoon', '#00bed0');
palette('pine', '#006559');

palette('soot', mix('earth', ['ink', 3]));
palette('bark', mix('earth', 'ink', ['chalk', 0.18]));
palette('lichen', mix('pine', 'earth', 'yellow', ['chalk', 2]));
palette('rush', mix('yellow', 'earth', ['chalk', 0.8]));
palette('straw', mix('yellow', ['chalk', 4], ['earth', 0.3]));
palette('spring', mix('pine', ['yellow', 3], ['chalk', 1.5]));
palette('olive', mix('pine', 'earth', ['yellow', 1.5]));
palette('deep', mix('pine', 'ink', ['earth', 0.6]));
palette('jade', mix('pine', ['yellow', 0.4], ['chalk', 0.3]));
palette('mist', mix('pine', ['chalk', 4], ['yellow', 0.8]));
palette('clay', mix('earth', 'lake', ['yellow', 0.4]));
palette('fire', mix(['vermilion', 2], 'yellow'));
palette('amber', mix('vermilion', ['yellow', 3]));
palette('apricot', mix('vermilion', ['yellow', 3], ['chalk', 2]));
palette('honey', mix('yellow', ['chalk', 3], ['vermilion', 0.3]));
palette('pearl', mix(['chalk', 6], 'lagoon', ['blue', 0.4]));
palette('slate', mix('blue', 'earth', ['chalk', 0.8]));
palette('indigo', mix(['blue', 2], 'ink'));
palette('ocean', mix('blue', 'pine'));
palette('surf', mix('blue', ['lagoon', 3]));
palette('teal', mix('pine', ['lagoon', 2]));
palette('ice', mix('lagoon', ['chalk', 1.5]));

// Each row gives a pile of paint, the brush width and the points of one pull.
const lay = helper('lay', (type, rows, options = {}) => {
  for (const [color, width, ...xy] of rows) {
    const path = [];
    for (let i = 0; i < xy.length; i += 2) path.push([xy[i], xy[i + 1]]);
    stroke({
      color,
      brush: { type, width, reservoir: 3 },
      path,
      pressure: 0.9,
      load: 0.88,
      ...options,
    });
  }
});

lay(
  'flat',
  [
    ['olive', 245, -62, 43, 280, 105, 511, 18, 891, -15],
    ['jade', 232, -64, 172, 328, 239, 610, 132, 910, 108],
    ['lichen', 234, -67, 354, 215, 368, 522, 286, 900, 244],
    ['olive', 242, 920, 370, 577, 430, 260, 498, -40, 524],
    ['jade', 254, -72, 673, 234, 644, 610, 604, 902, 552],
    ['deep', 243, 910, 752, 470, 810, 170, 793, -68, 843],
    ['ocean', 214, -40, 976, 260, 934, 676, 932, 880, 919],
  ],
  { thinner: 0.35, end: 'stop' },
);
lay(
  'filbert',
  [
    ['deep', 154, 811, -100, 780, 148, 813, 478, 912, 714],
    ['pine', 128, 670, -60, 714, 221, 706, 412, 785, 620],
    ['jade', 89, 621, -40, 637, 181, 593, 391],
    ['spring', 130, 540, -65, 485, 113, 470, 264],
    ['rush', 147, 275, -49, 330, 126, 259, 395],
    ['yellow', 85, 169, 235, 298, 183, 388, 73],
    ['straw', 155, -74, 222, 122, 279, 347, 274, 498, 181],
    ['spring', 153, 4, -49, 82, 122, 114, 248],
    ['mist', 128, -70, 480, 97, 412, 221, 396, 420, 441],
    ['straw', 88, -40, 351, 174, 315, 308, 345],
    ['teal', 93, -48, 580, 87, 545, 319, 559],
    ['deep', 150, 29, 1032, 87, 787, 81, 659, 25, 468],
    ['pine', 126, 243, 468, 232, 625, 165, 806, 95, 1060],
    ['olive', 155, 95, 1024, 330, 906, 596, 840, 886, 842],
    ['deep', 120, 203, 1074, 420, 921, 690, 906, 868, 836],
    ['jade', 115, 539, 1050, 653, 923, 827, 896],
  ],
  { thinner: 0.38 },
);
lay(
  'flat',
  [
    ['deep', 46, -40, 150, 78, 496, 108, 677],
    ['jade', 59, 539, -22, 446, 85, 295, 100],
    ['rush', 50, 147, -36, 232, 159, 244, 282],
    ['spring', 45, 441, -40, 356, 101],
    ['mist', 60, 238, 498, 124, 559, -50, 613],
    ['olive', 51, 4, 429, 113, 624, 139, 823],
    ['spring', 26, 721, 686, 778, 398, 880, 157],
    ['olive', 50, 599, 782, 647, 580, 635, 273],
    ['pine', 32, 649, 1041, 754, 751, 857, 646],
    ['jade', 42, 72, 1032, 267, 908, 434, 891],
    ['rush', 33, 275, 1050, 494, 819],
  ],
  { load: 0.48, thinner: 0.6 },
);
lay(
  'round',
  [
    ['straw', 13, 178, 664, 169, 358, 189, -58],
    ['rush', 8, 92, 754, 51, 440, -28, 95],
    ['mist', 11, 76, 595, 32, 598, -6, 610],
    ['mist', 6, 830, 141, 785, 258, 753, 587],
    ['spring', 14, 566, 695, 684, 419, 741, 193],
    ['deep', 21, 563, 1060, 776, 864, 866, 836],
    ['lichen', 12, 212, 834, 264, 583, 246, 486],
  ],
  { load: 0.5, thinner: 0.42, end: 'flick' },
);
dry();
