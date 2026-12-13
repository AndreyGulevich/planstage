// Основа — результат api.create, включая ID, цель, ветку, область и дату.
export function fill(text,{sha1,sha2,delivery="mr",draft=false,project="https://gitlab.example.test/group/repo",file="client.js"}={}) {
  const values={приоритет:"P1",владелец:"Test",дата:"2027-01-01",участники:"Test и Reviewer"};
  const source=text.replace(/\{\{([^}]+)}}/g,(_,name)=>values[name]??_);
  const slug=source.match(/\| Планирование \| codex\/plan-([a-z0-9-]+)/)?.[1];
  if(!slug) throw Error("Нет ветки планирования");
  const stages=[sha1,sha2].map((sha,index)=>{
    const num="0"+(index+1), id="ST-"+num,check="CHECK-"+num;
    const done=!draft && !!sha;
    const status=done?(delivery==="mr"?"Merged":"Committed"):"Pending";
    const proof=done?(delivery==="mr"?"!"+(index+2):sha):"Нет";
    const result=done?"Пройдено":"Запланировано";
    const evidence=!done?"Доставка запланирована.":delivery==="mr"?"MR "+proof+". SHA "+sha+". CI успешно.":"Коммит "+sha+".";
    const title=index?"Остановка":"Запуск";
    const deps=index?"ST-01":"Нет";
    const chain="IM-01 | US-01 | FR-01 | Нет";
    const criterion="- ["+(done?"x":" ")+"] "+check+": "+title+" таймера";
    const log=done?"Пройдено, [результат]("+project+"/-/commit/"+sha+")":"Протокол ожидается.";
    const detail=`### ${id} — ${title}

#### 18.1. Паспорт этапа

Родитель — нет. Зависимости — ${deps}.
Ветка \`codex/stage-${slug}-${id}\`, ${status}. ${evidence}
Оценка +1/−0 = 1. Факт ${done?"+1/−0 = 1.":"ожидается."}

| ${chain} | ${check} |

#### 18.2. Границы этапа

${title} таймера

#### 18.3. Изменения файлов

${file} +1/−0

#### 18.4. Техническое решение

Добавить экспорт для команды

#### 18.5. Пошаговая реализация

Проверить команду и добавить константу

#### 18.6. Проверки этапа

${check}. ${log}

#### 18.7. Контроль размера

Оценка +1/−0 = 1. Запас 399.

#### 18.8. Критерии завершения этапа

Команда доступна через экспорт`;
    return {id,check,title,criterion,result,detail,
      row:`| ${id} | ${title} | ${deps} | 1 | 0 | 1 | ${proof} | ${status} |`,
      matrix:`| ${chain} | ${id} | ${check} | ${proof} |`};
  });
  const list=(field,sep="\n")=>stages.map(s=>s[field]).join(sep);
  const completed=!draft && !!sha2;
  const criteria=list("criterion");
  const bodies={
    2:"Два этапа реализации таймера.",
    3:"Управление таймером через команды.",
    4:"Плюс — единые команды. Минус — требуется обновление. Риск повторной команды.",
    5:"| IM-01 | Пользователь | Таймер | Выполнить команду | Управление | ST-01, ST-02 |",
    6:"| US-01 | Управление таймером |\n\n### US-01 — Управление таймером\n\nКлиент управляет таймером. Связи IM-01, FR-01, CHECK-01, CHECK-02.",
    7:"Нет UI. Библиотека принимает команду → меняет состояние таймера.",
    8:"| FR-01 | Команды | P1 | US-01 | CHECK-01, CHECK-02 |\n\n### FR-01 — Команды\n\nПоддержать US-01 и проверить CHECK-01, CHECK-02.",
    9:"Время выполнения команд постоянно.",
    10:"Исходный клиент не экспортировал команды.",
    11:"Обе команды доступны в модуле клиента.",
    12:"| Этап | Файл | + | − |\n| --- | --- | --- | --- |\n"+stages.map(s=>"| "+s.id+" | "+file+" | 1 | 0 |").join("\n"),
    13:"Повторный запуск оставляет таймер активным.",
    14:"Сохранить старые имена экспортов.",
    15:stages.map(s=>`| ${s.check} | ${s.title} | FR-01 | US-01 | ${s.id} | ${s.result} |`).join("\n")+"\n\n"+
      stages.map(s=>s.criterion+"\n- Статус — "+s.result).join("\n\n"),
    16:"Проверить команды независимо, затем последовательно.",
    17:"2 этапа, 0 подэтапов, 2 "+(delivery==="commit"?"коммита":"MR")+" реализации. +2/−0 = 2.\n\n"+list("row"),
    18:list("detail","\n\n"),
    19:list("matrix"),
    20:"При сбое вернуть прежнюю версию.",
    21:"Открытых вопросов нет.",
    22:"2026-12-13 — Экспортировать две команды.",
    23:completed?"final пройден.\n\n- Контракт FR-01 — [Клиент]("+project+"/-/blob/"+sha2+"/"+file+")":"Проверить экспорт обеих команд.",
    24:completed?"Клиент поддерживает обе команды.":"Запланирована поставка двух команд."
  };
  return source.replace(/^## (\d+)\. [^\n]+/gm,(title,n)=>n==="1"?title:title+"\n\n"+bodies[n])
    .replace("## Критерии приёмки\n\n","## Критерии приёмки\n\n"+criteria+"\n");
}
