import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ModelSelection, Provider, ProviderModel } from '../services/opencode';

interface Props {
  providers: Provider[];
  selectedModel: ModelSelection | null;
  freeMode: boolean;
  onSelectModel: (model: ModelSelection | null) => void;
}

interface ModelOption {
  value: string;
  label: string;
  providerId: string | null;
  providerLabel: string;
  model: ProviderModel | null;
}

function normalizeSearch(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').trim();
}

function matchesSearch(values: Array<string | undefined>, query: string): boolean {
  if (!query) return true;
  return normalizeSearch(values.filter((value): value is string => Boolean(value)).join(' ')).includes(query);
}

export function ModelPicker({ providers, selectedModel, freeMode, onSelectModel }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const listboxId = `${id}-models`;
  const normalizedQuery = normalizeSearch(query);

  const selectedProvider = selectedModel
    ? providers.find((provider) => provider.id === selectedModel.providerID)
    : undefined;
  const selectedCatalogModel = selectedProvider?.models?.[selectedModel?.modelID ?? ''];
  const selectedLabel = selectedModel
    ? `${selectedCatalogModel?.name ?? selectedModel.modelID} · ${selectedModel.providerID}`
    : freeMode ? 'Selecione um modelo pessoal configurado' : 'Padrão OpenCode';

  const defaultOption: ModelOption = {
    value: '',
    label: freeMode ? 'Limpar seleção do modelo pessoal' : 'Padrão OpenCode',
    providerId: null,
    providerLabel: 'Seleção padrão',
    model: null,
  };
  const showDefaultOption = matchesSearch([defaultOption.label], normalizedQuery);
  const groups = useMemo(() => providers.flatMap((provider) => {
    const models = Object.values(provider.models ?? {}).filter((model) => matchesSearch([
      provider.name,
      provider.id,
      model.name,
      model.id,
    ], normalizedQuery));
    return models.length > 0 ? [{ provider, models }] : [];
  }), [providers, normalizedQuery]);

  const visibleOptions = [
    ...(showDefaultOption ? [defaultOption] : []),
    ...groups.flatMap(({ provider, models }) => models.map((model) => ({
      value: `${provider.id}/${model.id}`,
      label: model.name ?? model.id,
      providerId: provider.id,
      providerLabel: `${provider.name ?? provider.id} · ${provider.id}`,
      model,
    }))),
  ];
  const activeOption = visibleOptions[activeIndex];
  const activeDescendant = activeOption ? `${listboxId}-option-${activeIndex}` : undefined;

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open]);

  function closePicker(restoreFocus = false) {
    setOpen(false);
    setQuery('');
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function choose(option: ModelOption) {
    if (option.model && option.providerId) {
      onSelectModel({ providerID: option.providerId, modelID: option.model.id });
    } else {
      onSelectModel(null);
    }
    closePicker(true);
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (visibleOptions.length === 0) return;
      setActiveIndex((current) => Math.min(current + 1, visibleOptions.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (visibleOptions.length === 0) return;
      setActiveIndex((current) => Math.max(current - 1, 0));
    } else if (event.key === 'Home' && visibleOptions.length > 0) {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End' && visibleOptions.length > 0) {
      event.preventDefault();
      setActiveIndex(visibleOptions.length - 1);
    } else if (event.key === 'Enter' && activeOption) {
      event.preventDefault();
      choose(activeOption);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closePicker(true);
    }
  }

  let optionIndex = 0;
  return (
    <div className="model-picker__select" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="model-picker__trigger"
        aria-label={`Modelo da conversa: ${selectedLabel}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        onClick={() => {
          if (open) closePicker();
          else { setQuery(''); setActiveIndex(0); setOpen(true); }
        }}
      >
        <span title={selectedLabel}>{selectedLabel}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && <div className="model-picker__dropdown">
        <input
          ref={searchRef}
          className="model-picker__search"
          type="search"
          value={query}
          placeholder="Buscar modelo ou provedor…"
          aria-label="Filtrar modelos por texto"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-activedescendant={activeDescendant}
          onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
          onKeyDown={handleSearchKeyDown}
        />
        <div className="model-picker__results" id={listboxId} role="listbox" aria-label="Modelos disponíveis">
          {showDefaultOption && <div role="group" aria-label={defaultOption.providerLabel}>
            <div
              id={`${listboxId}-option-${optionIndex}`}
              className={`model-picker__option${activeIndex === optionIndex ? ' model-picker__option--active' : ''}`}
              role="option"
              aria-selected={selectedModel === null}
              onMouseEnter={() => setActiveIndex(0)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(defaultOption)}
            >{defaultOption.label}</div>
          </div>}
          {(() => {
            if (showDefaultOption) optionIndex += 1;
            return groups.map(({ provider, models }) => <div key={provider.id} role="group" aria-label={`${provider.name ?? provider.id} · ${provider.id}`}>
              {models.map((model) => {
                const currentIndex = optionIndex;
                optionIndex += 1;
                const value = `${provider.id}/${model.id}`;
                const selected = selectedModel?.providerID === provider.id && selectedModel.modelID === model.id;
                return <div
                  key={value}
                  id={`${listboxId}-option-${currentIndex}`}
                  className={`model-picker__option${activeIndex === currentIndex ? ' model-picker__option--active' : ''}`}
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(currentIndex)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose({ value, label: model.name ?? model.id, providerId: provider.id, providerLabel: provider.name ?? provider.id, model })}
                >
                  <span>{model.name ?? model.id}</span><small>{provider.name ?? provider.id} · {provider.id}</small>
                </div>;
              })}
            </div>);
          })()}
        </div>
        {visibleOptions.length === 0 && <p className="model-picker__empty" role="status">Nenhum modelo corresponde ao filtro.</p>}
      </div>}
    </div>
  );
}
