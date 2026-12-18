// Rasgos de cada campeón para recomendar picks por composición de equipo.
// Formato: 'Id de Data Dragon': 'posiciones;rasgos'
//   Posiciones: T superior, J jungla, M medio, B tirador, S apoyo (la primera es la habitual).
//   Daño: A mágico, M mixto (sin letra: físico).
//   F primera línea (aguanta), E inicia peleas, C mucho control, P protege a los suyos,
//   K poke/alcance, D se lanza a por los de atrás (asesino o diver), H se cura o regenera mucho,
//   X destroza tanques (% de vida o daño verdadero), W daño en área en peleas, L escala al final.
// Los campeones que no estén aquí se deducen de sus etiquetas de Riot.
const CHAMP_TRAITS = {
  Aatrox: 'T;FHW', Ahri: 'M;ACD', Akali: 'MT;AD', Akshan: 'MT;D', Alistar: 'S;FECP', Ambessa: 'T;DE',
  Amumu: 'JS;AFECW', Anivia: 'M;ACKWL', Annie: 'MS;ACDW', Aphelios: 'B;WL', Ashe: 'BS;CK', AurelionSol: 'M;AKWL',
  Aurora: 'MT;ACD', Azir: 'M;ACKWL', Bard: 'S;ACP', Belveth: 'J;XHL', Blitzcrank: 'S;FEC', Brand: 'SM;AKW',
  Braum: 'S;FPC', Briar: 'J;DH', Caitlyn: 'B;K', Camille: 'T;DCX', Cassiopeia: 'MT;ACWL', Chogath: 'TM;AFCH',
  Corki: 'M;MK', Darius: 'T;FHW', Diana: 'JM;ADEW', DrMundo: 'TJ;FHX', Draven: 'B;', Ekko: 'JM;AD',
  Elise: 'J;ADC', Evelynn: 'J;AD', Ezreal: 'B;K', Fiddlesticks: 'J;ACEW', Fiora: 'T;XHL', Fizz: 'M;AD',
  Galio: 'MS;AFECW', Gangplank: 'T;KWL', Garen: 'T;FH', Gnar: 'T;FECW', Gragas: 'JTS;AFEC', Graves: 'J;D',
  Gwen: 'TJ;AXH', Hecarim: 'J;FDE', Heimerdinger: 'MTS;AK', Hwei: 'MS;ACKW', Illaoi: 'T;FHW', Irelia: 'TM;DH',
  Ivern: 'J;AP', Janna: 'S;AP', JarvanIV: 'J;FECW', Jax: 'TJ;DHL', Jayce: 'TM;K', Jhin: 'B;KC',
  Jinx: 'B;WL', Kaisa: 'B;MDL', Kalista: 'B;C', Karma: 'SM;AKP', Karthus: 'JM;AWL', Kassadin: 'M;ADL',
  Katarina: 'M;ADW', Kayle: 'T;ML', Kayn: 'J;DH', Kennen: 'T;AECW', Khazix: 'J;D', Kindred: 'J;L',
  Kled: 'T;DE', KogMaw: 'B;MXL', KSante: 'T;FCP', Leblanc: 'M;AD', LeeSin: 'J;DE', Leona: 'S;FEC',
  Lillia: 'J;AW', Lissandra: 'M;AECW', Lucian: 'BM;D', Lulu: 'S;AP', Lux: 'SM;ACK', Malphite: 'TS;AFECW',
  Malzahar: 'M;AC', Maokai: 'SJT;AFEC', MasterYi: 'J;XHL', Mel: 'MS;AK', Milio: 'S;AP', MissFortune: 'BS;WK',
  MonkeyKing: 'TJ;FDEW', Mordekaiser: 'T;AFH', Morgana: 'SM;ACP', Naafiri: 'M;D', Nami: 'S;APC', Nasus: 'T;FHL',
  Nautilus: 'S;FEC', Neeko: 'MS;ACEW', Nidalee: 'J;AK', Nilah: 'B;DHW', Nocturne: 'J;DE', Nunu: 'J;AFEC',
  Olaf: 'JT;FH', Orianna: 'M;ACWP', Ornn: 'T;FECW', Pantheon: 'SMT;DE', Poppy: 'TJS;FCP', Pyke: 'S;DC',
  Qiyana: 'MJ;DW', Quinn: 'T;D', Rakan: 'S;AEC', Rammus: 'J;FEC', RekSai: 'J;DE', Rell: 'S;FEC',
  Renata: 'S;AP', Renekton: 'T;FH', Rengar: 'JT;D', Riven: 'T;DH', Rumble: 'TM;AW', Ryze: 'MT;AL',
  Samira: 'B;DW', Sejuani: 'J;FECW', Senna: 'SB;KHL', Seraphine: 'SBM;ACWP', Sett: 'TS;FECW', Shaco: 'JS;D',
  Shen: 'TS;FPE', Shyvana: 'JT;MFW', Singed: 'T;AF', Sion: 'T;FEC', Sivir: 'B;W', Skarner: 'JT;FEC',
  Smolder: 'BM;KL', Sona: 'S;AWPL', Soraka: 'S;AHP', Swain: 'SMT;AFHW', Sylas: 'MJ;ADH', Syndra: 'M;ACK',
  TahmKench: 'ST;FPH', Taliyah: 'JM;ACW', Talon: 'MJ;D', Taric: 'S;FPC', Teemo: 'T;AK', Thresh: 'S;ECP',
  Tristana: 'BM;DL', Trundle: 'JT;FXH', Tryndamere: 'T;DL', TwistedFate: 'M;AC', Twitch: 'BJ;DWL', Udyr: 'JT;FH',
  Urgot: 'T;FX', Varus: 'BM;KC', Vayne: 'BT;XL', Veigar: 'MS;ACL', Velkoz: 'SM;AK', Vex: 'M;ACD',
  Vi: 'J;DEC', Viego: 'J;DH', Viktor: 'M;AKWL', Vladimir: 'MT;AHWL', Volibear: 'JT;FEH', Warwick: 'JT;FHC',
  Xayah: 'B;L', Xerath: 'MS;AK', XinZhao: 'J;DE', Yasuo: 'MTB;DWL', Yone: 'MT;MDW', Yorick: 'T;XL',
  Yuumi: 'S;AHP', Yunara: 'B;L', Zac: 'J;AFECW', Zed: 'M;D', Zeri: 'B;L', Ziggs: 'MB;AK', Zilean: 'SM;APL',
  Zoe: 'M;AK', Zyra: 'SJ;ACKW'
};
