// Replaces the clipboard with a space (opened by wipeClipboard). navigator.clipboard needs focus, which this page never has.
document.querySelector('textarea').select();
document.execCommand('copy');
