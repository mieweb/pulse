import { cleanDisplayText, graphemes } from '@/utils/display-text';

// Same light fills with dark lettering on the Mac, on the ruler and in Sharing.
const colors = ['#79DFCF', '#FFC078', '#B9ADFF', '#80CAFF', '#FFABB9', '#B9E487', '#F8DB75'];

export function presenceIdentity(id: string, name: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const initial = graphemes((cleanDisplayText(name, 60) ?? '?').toUpperCase())[0];
  return { initial, color: colors[hash % colors.length] };
}
