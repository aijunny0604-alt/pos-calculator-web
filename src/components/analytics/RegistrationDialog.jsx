import { useRef, useState, useEffect } from 'react';
import { PackagePlus, Check } from 'lucide-react';
import OrderConfirmEditable from './OrderConfirmEditable';

export default function RegistrationDialog(props) {
  const ref = useRef(null);
  const order = props.pending.action === 'saveOrder';
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="mv-dialog" aria-label={order ? '주문 등록' : '제품 등록'}
    onCancel={e => { e.preventDefault(); if (!props.executing) props.onCancel(); }}>
    {order ? <OrderConfirmEditable {...props}/> : <ProductEditor {...props}/>}
  </dialog>;
}

function ProductEditor({pending, products = [], executing, onCancel, onConfirm, remaining, onSkip}) {
  const [fields, set] = useState(pending.params);
  const name = fields.name?.trim() || "";
  const category = fields.category?.trim() || '미분류';
  const duplicate = products.some(p => p.name?.trim().toLowerCase() === name.toLowerCase());
  const valid = name && !duplicate && ['wholesale','retail','stock'].every(k =>
    /^\d+$/.test(fields[k]) && Number.isSafeInteger(+fields[k]) && +fields[k] >= (k === 'stock' ? 0 : 1));
  const params = {name, category, wholesale:+fields.wholesale, retail:+fields.retail, stock:+fields.stock};
  const field = (key, label, hint, numeric = false) => <label>{label}
    <input value={fields[key]} placeholder={hint} inputMode={numeric ? 'numeric' : 'text'}
      onFocus={e => numeric && e.target.select()}
      onChange={e => set({...fields, [key]:numeric ? e.target.value.replace(/,/g,'') : e.target.value})}/>
    {numeric && key !== 'stock' && +fields[key] > 0 && <small>{(+fields[key]).toLocaleString('ko-KR')}원</small>}
  </label>;
  return <section className="mv-product">
    <header><PackagePlus size={23}/>제품 등록 {remaining > 1 && <small>확인 대기 {remaining}건</small>}</header>
    <div className="mv-fields">
      {field('name','제품명','제품명과 규격 입력')}
      <div>{field('category','카테고리','미분류')}{field('stock','초기 재고 (개)','0',true)}</div>
      <div>{field('wholesale','도매가 (원)','금액 입력',true)}{field('retail','소비자가 (원)','금액 입력',true)}</div>
      <p role="status">{duplicate ? '같은 이름의 제품이 있습니다. 제품명과 규격을 확인하세요.' : valid ? '등록할 제품명과 가격을 확인하세요.' : '제품명과 두 가격을 입력하세요. 가격은 1원 이상, 재고는 0개 이상 정수입니다.'}</p>
    </div>
    <footer><button disabled={executing} onClick={onCancel}>{remaining > 1 ? '전체 취소' : '취소'}</button>
      {remaining > 1 && <button disabled={executing} onClick={onSkip}>건너뛰기</button>}
      <button disabled={executing || !valid} onClick={() => onConfirm({...pending,params})}><Check size={17}/>{executing ? '등록 중' : '제품 등록'}</button>
    </footer>
  </section>;
}
