import React from 'react';
import POSInterface from '../components/POSInterface';

interface POSProps {
  salesHistory: any[];
  setSalesHistory: (val: any[]) => void;
  inventory: any[];
}

const POS: React.FC<POSProps> = ({ salesHistory, setSalesHistory, inventory }) => {
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
      <POSInterface 
        salesHistory={salesHistory} 
        setSalesHistory={setSalesHistory} 
        inventory={inventory}
        isVoucherMode={false} 
      />
    </div>
  );
};

export default POS;
