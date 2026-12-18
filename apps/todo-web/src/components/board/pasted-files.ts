/** A pasted screenshot is called "image.png"; give it a name that says when. */
export function namePasted(files: File[], pastedName: (when: string) => string) {
  const stamp = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const when = `${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}.${pad(stamp.getMinutes())}.${pad(stamp.getSeconds())}`;
  return files.map((file, index) => {
    if (!/^image\.\w+$/i.test(file.name)) return file;
    const extension = file.name.split(".").pop();
    const suffix = files.length > 1 ? ` (${index + 1})` : "";
    return new File([file], `${pastedName(when)}${suffix}.${extension}`, { type: file.type });
  });
}
