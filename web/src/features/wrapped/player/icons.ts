import type { Brand } from '@/lib/brands';
import type { Review } from '../review';
import { createCanvas } from './draw';
import type { Icons } from './sketches';

const SIZE = 256;

/** 把用到的品牌图标画成统一大小：镂空的标志反白，自带底色的头像保持原样。 */
export async function loadIcons({ models, clients }: Review): Promise<Icons> {
  const brands = [...models.map(({ brand }) => brand), ...clients?.items.map(({ brand }) => brand) ?? []].filter((brand): brand is Brand => brand !== undefined);
  const logos = new Map(brands.map(({ logo }) => [logo.id, logo.src]));
  const loaded = await Promise.all([...logos].map(async ([id, src]): Promise<[string, HTMLCanvasElement] | null> => {
    const image = new Image();
    image.src = src;
    try {
      await image.decode();
    } catch {
      return null; // 图标取不到只是少一个装饰
    }
    const g = createCanvas(SIZE, SIZE, true);
    const ratio = image.naturalWidth / image.naturalHeight || 1;
    const [width, height] = ratio > 1 ? [SIZE, SIZE / ratio] : [SIZE * ratio, SIZE];
    g.drawImage(image, (SIZE - width) / 2, (SIZE - height) / 2, width, height);
    const { data } = g.getImageData(0, 0, SIZE, SIZE);
    let covered = 0;
    for (let offset = 3; offset < data.length; offset += 4) if (data[offset] > 127) covered++;
    if (covered / (SIZE * SIZE) < 0.7) {
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, SIZE, SIZE);
    }
    return [id, g.canvas];
  }));
  return new Map(loaded.filter((entry) => entry !== null));
}
