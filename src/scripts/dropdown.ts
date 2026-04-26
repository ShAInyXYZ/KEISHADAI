/**
 * Custom dropdown component — replaces native <select> with styled dropdowns.
 * Call upgradeDropdowns() after DOM is ready.
 */

export function upgradeDropdowns(scope: HTMLElement = document.body) {
  scope.querySelectorAll('select:not([data-upgraded])').forEach(sel => {
    const select = sel as HTMLSelectElement;
    select.setAttribute('data-upgraded', '1');
    select.style.display = 'none';

    // Create wrapper
    const wrap = document.createElement('div');
    wrap.className = 'kd-dropdown';
    // Inherit classes for sizing
    if (select.classList.contains('toolbar-select')) wrap.classList.add('kd-toolbar');
    if (select.classList.contains('ai-compact-select')) wrap.classList.add('kd-compact');
    if (select.classList.contains('ai-bar-model')) wrap.classList.add('kd-bar-model');
    if (select.id) wrap.setAttribute('data-for', select.id);

    // Button (shows current value)
    const btn = document.createElement('button');
    btn.className = 'kd-btn';
    btn.type = 'button';
    const btnLabel = document.createElement('span');
    btnLabel.className = 'kd-btn-label';
    const btnArrow = document.createElement('span');
    btnArrow.className = 'kd-btn-arrow';
    btnArrow.innerHTML = '<svg width="8" height="5" viewBox="0 0 8 5"><path d="M1 1l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    btn.appendChild(btnLabel);
    btn.appendChild(btnArrow);

    // Dropdown panel
    const panel = document.createElement('div');
    panel.className = 'kd-panel';

    function buildOptions() {
      panel.innerHTML = '';
      for (const child of select.children) {
        if (child.tagName === 'OPTGROUP') {
          const group = child as HTMLOptGroupElement;
          const groupEl = document.createElement('div');
          groupEl.className = 'kd-group';
          groupEl.textContent = group.label;
          panel.appendChild(groupEl);
          for (const opt of group.children) {
            panel.appendChild(makeItem(opt as HTMLOptionElement));
          }
        } else if (child.tagName === 'OPTION') {
          panel.appendChild(makeItem(child as HTMLOptionElement));
        }
      }
    }

    function makeItem(opt: HTMLOptionElement): HTMLElement {
      const item = document.createElement('div');
      item.className = 'kd-item';
      if (opt.value === select.value) item.classList.add('active');
      item.textContent = opt.textContent || '';
      item.setAttribute('data-value', opt.value);
      item.addEventListener('click', () => {
        select.value = opt.value;
        select.dispatchEvent(new Event('change'));
        syncLabel();
        close();
      });
      return item;
    }

    function syncLabel() {
      const opt = select.options[select.selectedIndex];
      btnLabel.textContent = opt ? opt.textContent || '' : '';
      // Update active state
      panel.querySelectorAll('.kd-item').forEach(item => {
        item.classList.toggle('active', (item as HTMLElement).dataset.value === select.value);
      });
    }

    let isOpen = false;

    function open() {
      if (isOpen) return;
      isOpen = true;
      buildOptions();

      // Append to body so it escapes any overflow clipping
      document.body.appendChild(panel);
      panel.style.display = '';
      panel.style.position = 'fixed';
      wrap.classList.add('open');

      // Position: above or below depending on space
      const rect = btn.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      panel.style.minWidth = `${rect.width}px`;
      panel.style.left = `${rect.left}px`;
      panel.classList.remove('kd-above', 'kd-below');
      if (spaceBelow < 200 && spaceAbove > spaceBelow) {
        panel.style.bottom = `${window.innerHeight - rect.top + 4}px`;
        panel.style.top = 'auto';
      } else {
        panel.style.top = `${rect.bottom + 4}px`;
        panel.style.bottom = 'auto';
      }

      // Scroll active item into view
      setTimeout(() => {
        const active = panel.querySelector('.kd-item.active') as HTMLElement;
        if (active) active.scrollIntoView({ block: 'nearest' });
      }, 0);

      // Close on outside click
      setTimeout(() => document.addEventListener('mousedown', outsideClick), 0);
    }

    function close() {
      isOpen = false;
      panel.style.display = 'none';
      // Move back into wrapper so it stays associated
      wrap.appendChild(panel);
      wrap.classList.remove('open');
      document.removeEventListener('mousedown', outsideClick);
    }

    function outsideClick(e: MouseEvent) {
      if (!wrap.contains(e.target as Node) && !panel.contains(e.target as Node)) close();
    }

    btn.addEventListener('click', () => { isOpen ? close() : open(); });

    // If the native select changes programmatically, sync
    select.addEventListener('change', () => syncLabel());
    const observer = new MutationObserver(() => syncLabel());
    observer.observe(select, { attributes: true, childList: true, subtree: true });

    // Intercept programmatic value sets
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!;
    Object.defineProperty(select, 'value', {
      set(v) { desc.set!.call(select, v); syncLabel(); },
      get() { return desc.get!.call(select); },
    });

    // Assemble
    panel.style.display = 'none';
    wrap.appendChild(btn);
    wrap.appendChild(panel);
    select.parentNode!.insertBefore(wrap, select);

    syncLabel();
  });
}
