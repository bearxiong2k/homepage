import { bundleFilenameForDocument, downloadBytes } from './bundle.js';
import { libraryFilenameForTitle } from './library-package.js';
import { bundleFolderNameForDocument, libraryFolderNameForTitle } from './folder-package.js';
import {
  canUseDirectoryAccess,
  canUseFileSystemAccess,
  ensureFileHandlePermission,
  pickAnnotatorBundleSaveHandle,
  pickAnnotatorPackageDirectory,
  writeBytesToFileHandle,
  writeFilesToDirectoryHandle
} from './file-access.js';

function chooseDestination({ kind, folderName, filename }, showDialog, error) {
  const folders = canUseDirectoryAccess();
  const files = canUseFileSystemAccess();
  if (!folders && !files && !error) return 'download';
  const actions = [];
  if (folders) actions.push({ value: 'folder', label: 'Choose folder…' });
  if (files) actions.push({ value: 'zip', label: 'Save ZIP…' });
  if (!files || error) actions.push({ value: 'download', label: 'Download ZIP' });
  actions[0].className = 'primary';
  actions.push({ value: 'cancel', label: 'Cancel' });
  const instructions = folders
    ? `Create an empty folder named “${folderName}” or select an existing ${kind} folder to update it. Choose the package folder itself. You can also save a ZIP file.`
    : `Save a portable copy as “${filename}”.`;
  return showDialog({
    title: error ? 'Choose another save location' : `Save ${kind}`,
    body: error ? `${error.message}\n\n${instructions}` : instructions,
    actions,
    cancelValue: 'cancel'
  });
}

async function packageForSave(storage, doc, showDialog) {
  const library = await storage.getCurrentLibraryContext();
  if (doc && !library) {
    const handle = await storage.getDocumentFileHandle(doc.id);
    const mode = handle ? 'bundle' : await showDialog({
      title: 'Save current source',
      body: 'A single bundle includes this source and its notes. A new library includes all sources and notes in this browser and becomes your current library.',
      actions: [
        { value: 'bundle', label: 'Single bundle', className: 'primary' },
        { value: 'library', label: 'New library package' },
        { value: 'cancel', label: 'Cancel' }
      ],
      cancelValue: 'cancel'
    });
    if (!mode || mode === 'cancel') return null;
    if (mode === 'bundle') {
      return {
        kind: 'bundle',
        handle,
        filename: bundleFilenameForDocument(doc),
        folderName: bundleFolderNameForDocument(doc)
      };
    }
  }
  const context = library || await storage.prepareLibraryFromDocuments(doc?.id);
  return {
    kind: 'library',
    context,
    newLibrary: !library,
    handle: context.fileHandle,
    filename: libraryFilenameForTitle(context.title),
    folderName: libraryFolderNameForTitle(context.title)
  };
}

export async function savePackage({ storage, doc = null, showDialog, progress = () => {}, download = downloadBytes }) {
  const target = await packageForSave(storage, doc, showDialog);
  if (!target) return { cancelled: true };
  const { kind, context, filename, folderName } = target;
  let handle = target.handle;
  let error = null;
  let archive;
  for (;;) {
    const mode = handle ? 'current' : await chooseDestination(target, showDialog, error);
    if (!mode || mode === 'cancel') return { cancelled: true };
    // Request permission or open the picker while the user's click is still active.
    try {
      if (mode === 'folder') handle = await pickAnnotatorPackageDirectory(`annotator-${kind}-save`);
      if (mode === 'zip') handle = await pickAnnotatorBundleSaveHandle(filename);
      if (mode === 'current' && !await ensureFileHandlePermission(handle)) {
        throw new Error(`Permission to update “${handle.name}” was denied.`);
      }
    } catch (failure) {
      if (failure.name === 'AbortError') return { cancelled: true };
      error = failure;
      handle = null;
      continue;
    }
    if (mode !== 'download' && !handle) return { cancelled: true };
    const folder = handle?.kind === 'directory';
    const name = handle?.name || (folder ? folderName : filename);
    progress(mode === 'download' ? `Preparing “${filename}” for download…` : `Saving ${kind} to “${name}”…`);
    // A data error must surface as a failed export, never as a stale picker.
    let files;
    if (folder) {
      files = context
        ? await storage.exportCurrentLibraryFolderFiles(context)
        : await storage.exportDocumentBundleFolderFiles(doc.id);
    } else {
      archive ??= context
        ? await storage.exportCurrentLibraryPackage(context)
        : await storage.exportDocumentBundle(doc.id);
    }
    if (mode === 'download') {
      download(archive, filename);
    } else {
      try {
        if (folder) await writeFilesToDirectoryHandle(handle, files, { trustedExistingPackage: handle === target.handle });
        else await writeBytesToFileHandle(handle, archive);
      } catch (failure) {
        error = failure;
        handle = null;
        continue;
      }
    }
    const result = { name, kind, downloaded: mode === 'download' };
    // A new library becomes current only once a portable copy has been written or requested.
    try {
      if (target.newLibrary) await storage.writeCurrentLibraryContext(context, { ifEmpty: true });
      if (handle && handle !== target.handle) {
        const remembered = context
          ? await storage.setCurrentLibraryFileHandle(handle, context.id)
          : await storage.setDocumentFileHandle(doc.id, handle);
        if (!remembered) result.warning = 'This location could not be remembered for the next save.';
      }
    } catch (failure) {
      result.warning = target.newLibrary && failure?.name === 'ConstraintError'
        ? 'Another library is open. It remains your current library.'
        : 'The browser could not remember this package for the next save.';
    }
    return result;
  }
}

export function packageSaveNotice(result) {
  if (result.cancelled) return { title: 'Save cancelled', body: 'Your work stays in this browser.', state: 'cancelled' };
  const label = result.kind === 'library' ? 'Library' : 'Bundle';
  const title = result.downloaded ? 'Download started' : `${label} saved`;
  const body = result.downloaded ? `Check your downloads for “${result.name}”.` : `“${result.name}”`;
  return { title, body: result.warning ? `${body} ${result.warning}` : body, state: 'success' };
}
