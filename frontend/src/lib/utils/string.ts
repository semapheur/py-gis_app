export function capitalize(str: string) {
  return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

export function rsplit(
  value: string,
  separator: string,
  maxsplit = 1,
): string[] {
  if (separator.length === 0) {
    throw new Error("Separator cannot be empty");
  }

  if (maxsplit === 0 || value.length === 0) {
    return [value];
  }

  const limit = maxsplit < 0 ? Infinity : maxsplit;
  const result: string[] = [];

  let end = value.length;
  let splits = 0;

  while (splits < limit) {
    const index = value.lastIndexOf(separator, end - 1);

    if (index === -1) {
      break;
    }

    result.push(value.slice(index + separator.length, end));
    end = index;
    splits++;
  }

  result.push(value.slice(0, end));

  return result.reverse();
}
