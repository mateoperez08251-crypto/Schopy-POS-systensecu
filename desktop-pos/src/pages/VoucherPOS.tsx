import React from 'react';
import POSInterface from '../components/POSInterface';

interface VoucherPOSProps {
  salesHistory: any[];
  setSalesHistory: (val: any[]) => void;
  inventory: any[];
}

const VoucherPOS: React.FC<VoucherPOSProps> = ({ salesHistory, setSalesHistory, inventory }) => {
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
      <POSInterface
        salesHistory={salesHistory}
        setSalesHistory={setSalesHistory}
        inventory={inventory}
        isVoucherMode={true}
      />
    </div>
  );
};

export default VoucherPOS;
