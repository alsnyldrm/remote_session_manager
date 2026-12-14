import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

export default async function setWindowsResources(context) {
  if (context.electronPlatformName !== 'win32') return;
  const appInfo = context.packager.appInfo;
  const filename = path.join(context.appOutDir, appInfo.productFilename + '.exe');
  const exe = NtExecutable.from(await readFile(filename), { ignoreCert: true });
  const resources = NtExecutableResource.from(exe);
  const icon = Data.IconFile.from(await readFile(path.join(context.packager.projectDir, 'build', 'icon.ico')));
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  for (const group of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icon.icons.map((frame) => frame.data));
  }
  if (!groups.length) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 101, 1033, icon.icons.map((frame) => frame.data));
  }
  for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
    const name = appInfo.productName;
    const [major, minor, patch] = appInfo.version.split('.').map(Number);
    for (const language of info.getAllLanguagesForStringValues()) {
      info.setFileVersion(major, minor, patch, 0, language.lang);
      info.setProductVersion(major, minor, patch, 0, language.lang);
      info.setStringValues(language, {
        CompanyName: name, ProductName: name, FileDescription: name,
        OriginalFilename: appInfo.productFilename + '.exe', InternalName: 'RemoteSessionManager',
      });
    }
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  const intermediate = filename + '.resources';
  await writeFile(intermediate, Buffer.from(exe.generate()));
  await rename(intermediate, filename);
}
