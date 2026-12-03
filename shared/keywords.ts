// Curated bilingual vocabulary so English scripts can hit Chinese-tagged local libraries (and vice versa)
// even without an LLM or semantic model enabled. Unknown terms are preserved for manual searches.
export const KEYWORD_GROUPS = [
  ['自然', 'nature'], ['城市', 'city', 'urban'], ['夜景', '夜晚', '夜间', 'night'], ['白天', '日间', 'daytime'], ['海洋', '大海', '海边', 'ocean', 'sea', 'beach'],
  ['森林', '树林', 'forest', 'woods'], ['山', '山脉', 'mountain'], ['天空', 'sky'], ['日落', '夕阳', 'sunset'],
  ['工作', '办公', '办公室', 'office', 'work'], ['团队', '合作', 'team', 'teamwork'], ['会议', 'meeting'],
  ['科技', '技术', 'technology', 'tech'], ['电脑', 'computer', 'laptop'], ['手机', 'phone', 'smartphone'],
  ['产品', '商品', 'product'], ['购物', '电商', 'shopping', 'ecommerce'], ['商业', '商务', 'business'],
  ['咖啡', 'coffee'], ['美食', '食物', 'food'], ['烹饪', '做饭', 'cooking'], ['旅行', '旅游', 'travel'],
  ['运动', '健身', 'fitness', 'sport'], ['跑步', 'running'], ['家庭', '家人', 'family'], ['儿童', '孩子', 'children'],
  ['宠物', 'pet'], ['猫', 'cat'], ['狗', 'dog'], ['汽车', 'car'], ['人物', 'people', 'person'],
  ['快乐', '开心', 'happy'], ['平静', '舒缓', 'calm', 'relaxing'], ['励志', '激励', 'inspiring', 'motivational'],
  ['背景音乐', '配乐', 'bgm', 'music'], ['音效', 'sfx', 'sound effect'], ['钢琴', 'piano'], ['吉他', 'guitar'],
  ['雨', '雨声', 'rain'], ['风', '风声', 'wind'], ['掌声', 'applause'],
  // Apparel, faux fur, textiles, tailoring, craftsmanship & studio production
  ['皮草', '人造皮草', '仿皮草', '毛皮', '毛绒', 'fur', 'faux fur', 'faux'],
  ['外套', '大衣', '夹克', '服装', '成衣', '时装', 'coat', 'coats', 'outerwear', 'jacket', 'garment', 'apparel', 'fashion', 'collection'],
  ['制作', '工艺', '手工', '生产', '加工', '工厂', '工坊', 'craft', 'crafted', 'making', 'production', 'workshop', 'factory', 'handmade'],
  ['缝制', '缝纫', '车缝', '拼接', '针线', '接缝', 'stitch', 'stitching', 'seam', 'seams', 'sew', 'sewing', 'join', 'tailor', 'tailoring'],
  ['裁剪', '剪裁', '版型', '裁片', '打版', 'cut', 'cutting', 'pattern', 'piece', 'pieces', 'panels', 'panel'],
  ['面料', '布料', '织物', '纤维', '毛流', '里布', '内衬', '底布', 'fabric', 'textile', 'fibre', 'fibres', 'fiber', 'fibers', 'pile', 'lining', 'backing'],
  ['衣领', '领口', '袖子', '袖口', '梳理', '刷毛', 'collar', 'sleeve', 'sleeves', 'brush', 'brushing'],
  ['质检', '检查', '检验', '品质', '品控', 'inspection', 'inspect', 'quality', 'check'],
  // Beauty, home, studio & digital commerce
  ['美妆', '护肤', '化妆品', 'beauty', 'skincare', 'cosmetics', 'makeup'],
  ['家居', '室内', '家具', '装修', 'home', 'interior', 'furniture', 'decor'],
  ['设计', '创意', '工作室', 'design', 'creative', 'studio'],
  ['包装', '开箱', '快递', '礼盒', 'packaging', 'unboxing', 'package', 'box']
] as const;

function matches(text: string, word: string): boolean {
  return /[\u3400-\u9fff]/u.test(word) ? text.includes(word)
    : new RegExp(`(?:^|[^a-z])${word}(?:$|[^a-z])`, 'u').test(text);
}
export function expandKeywords(text: string): string[] {
  const normalized = text.toLowerCase();
  const original = normalized.split(/[\s_,，。;；\-.?!！？'"()（）【】[\]]+/u).filter(Boolean);
  return [...new Set([...original, ...KEYWORD_GROUPS.filter(group => group.some(word => matches(normalized, word))).flat()])];
}
export function englishSearchQuery(text: string): string {
  let result = text.toLowerCase();
  const replacements = KEYWORD_GROUPS.flatMap(group => {
    const english = group.find(word => /^[a-z ]+$/u.test(word))!;
    return group.filter(word => /[\u3400-\u9fff]/u.test(word)).map(word => ({ word, english }));
  }).sort((a, b) => b.word.length - a.word.length);
  for (const { word, english } of replacements) result = result.replaceAll(word, ` ${english} `);
  return [...new Set(result.trim().split(/\s+/u))].join(' ');
}
