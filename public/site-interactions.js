document.addEventListener('contextmenu',event=>event.preventDefault(),true);

let mouseSelection;
document.addEventListener('pointerdown',event=>{
  if (event.pointerType!=='mouse' || event.button!==0) return;
  const field=event.target.closest?.('input,textarea');
  mouseSelection={
    id:event.pointerId,x:event.clientX,y:event.clientY,
    field:typeof field?.selectionStart==='number' ? field : null,
    moved:false
  };
},true);
document.addEventListener('pointermove',event=>{
  if (mouseSelection?.id!==event.pointerId) return;
  mouseSelection.moved ||= Math.hypot(event.clientX-mouseSelection.x,event.clientY-mouseSelection.y)>2;
},true);
function collapseFieldSelection(field) {
  if (!field || !mouseSelection?.moved || mouseSelection.field!==field || field.selectionStart===field.selectionEnd) return;
  const caret=field.selectionDirection==='backward' ? field.selectionEnd : field.selectionStart;
  field.setSelectionRange(caret,caret);
}
for (const type of ['select','selectionchange']) {
  document.addEventListener(type,event=>collapseFieldSelection(event.target),true);
}
function endMouseSelection(event) {
  if (mouseSelection?.id!==event.pointerId) return;
  collapseFieldSelection(mouseSelection.field);
  mouseSelection=undefined;
}
document.addEventListener('pointerup',endMouseSelection,true);
document.addEventListener('pointercancel',endMouseSelection,true);
window.addEventListener('blur',()=>{ mouseSelection=undefined; });
document.addEventListener('selectstart',event=>{
  if (mouseSelection) event.preventDefault();
},true);
