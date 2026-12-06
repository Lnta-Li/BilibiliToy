import {canPlaceInArea,carriedAreas,defaultSecureAutoValue,defaultTransferRules,firstFree,getArea,relocate,slots,mainWarehouse,validInventory,wornSlots} from './public/inventory-model.js';

export function createInventoryActions({
  outsideAreas=[mainWarehouse],
  equippedSlots=wornSlots,
  rules=defaultTransferRules,
  secureAutoValue=defaultSecureAutoValue,
  getGrid=getArea,
  validate=validInventory,
  warehouses,
  preferredArea
}={}) {
  const {priorities,secureAllowed}=rules;
  const getItem=(items,id)=>{
    const item=items.find(entry=>entry.id===id);
    if (!item) throw new Error('该物品已不在当前位置。');
    return item;
  };
  const suitableSlots=definition=>equippedSlots.filter(slot=>slots[slot][1]===definition.type);
  const emptySlot=(items,definition)=>suitableSlots(definition).find(slot=>!items.some(entry=>entry.at.slot===slot));
  const move=(items,defs,item,target)=>relocate(items,defs,{id:item.id,...target},secureAllowed,{getGrid,validate,fallbackAreas:outsideAreas,warehouses});

  function findSpace(items,defs,item,area) {
    const rotated=!!item.at.rotated;
    return firstFree(items,defs,item,area,rotated,getGrid) ?? firstFree(items,defs,item,area,!rotated,getGrid);
  }

  const actions={
    equip(items,defs,id) {
      const item=getItem(items,id);
      const definition=defs.get(item.item);
      if (!suitableSlots(definition).length) throw new Error('该物品没有可用的装备槽。');
      if (equippedSlots.includes(item.at.slot)) throw new Error('该物品已装备。');
      const slot=emptySlot(items,definition);
      if (!slot) throw new Error('对应装备槽已占用。');
      move(items,defs,item,{slot});
    },
    transfer(items,defs,id) {
      const item=getItem(items,id);
      const definition=defs.get(item.item);
      const receiving=outsideAreas.includes(item.at.area);
      if (!receiving&&!carriedAreas.includes(item.at.area)&&!equippedSlots.includes(item.at.slot)) {
        throw new Error('此位置无法转移物品。');
      }
      const autoSecure=receiving&&definition.value>secureAutoValue&&secureAllowed.includes(definition.type);
      if (autoSecure) {
        const at=findSpace(items,defs,item,'secure');
        if (at) return move(items,defs,item,at);
      }
      if (receiving) {
        const slot=emptySlot(items,definition);
        if (slot) return move(items,defs,item,{slot});
      }
      const destinations=receiving ? (priorities[definition.type] ?? carriedAreas)
        : outsideAreas.includes(preferredArea) ? [preferredArea,...outsideAreas.filter(area=>area!==preferredArea)] : outsideAreas;
      for (const area of destinations) {
        if (autoSecure&&area==='secure') continue;
        if (!canPlaceInArea(definition,area,secureAllowed,null,warehouses)) continue;
        const at=findSpace(items,defs,item,area);
        if (at) return move(items,defs,item,at);
      }
      throw new Error('目标容器没有可用空间。');
    },
    quickUse(items,defs,id) {
      const item=getItem(items,id);
      if (outsideAreas.includes(item.at.area)) {
        const slot=emptySlot(items,defs.get(item.item));
        if (slot) {
          move(items,defs,item,{slot});
          return 'equip';
        }
      }
      actions.transfer(items,defs,id);
      return 'transfer';
    }
  };
  return actions;
}
