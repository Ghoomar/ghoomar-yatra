import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import * as XLSX from 'xlsx';
import { createAdminClient } from '@/lib/supabase/admin';
import { parseKotItemwiseBuffer } from '@/lib/petpooja/kot-parser';
import { parseMultidayBuffer } from '@/lib/petpooja/multiday-parser';
import { buildMultidayDiffPreview, applyMultidayDiff } from '@/lib/sales/multiday-diff';
import {
  normalizeDateStringToIso,
  parsePetpoojaAttendanceBuffer,
  stripEmployeeStatusSuffix,
} from '@/lib/petpooja/attendance-parser';
import { syncMonthAttendanceToPeriods, fetchAllRows } from '@/lib/salary-engine';

const UPLOAD_DIR =
  'C:/Users/nirak/.gemini/antigravity/brain/33ad74a0-4167-4483-9abc-de80754e3f39/.user_uploaded';

const FILES = {
  attendo: path.join(UPLOAD_DIR, 'media_1795941384502_2a339ac9.xlsx'),
  kot: path.join(UPLOAD_DIR, 'media_1795941384484_a5093f39.xlsx'),
  orderAudit: path.join(UPLOAD_DIR, 'media_1795941384499_4a0549fe.xlsx'),
  printCount: path.join(UPLOAD_DIR, 'media_1795941384499_fed50930.xlsx'),
  duePayment: path.join(UPLOAD_DIR, 'media_1795941384500_ade92369.xlsx'),
  complimentary: path.join(UPLOAD_DIR, 'media_1795941384500_694aef14.xlsx'),
  discounted: path.join(UPLOAD_DIR, 'media_1795941384500_b7ad5ef3.xlsx'),
};

const ADMIN_USER_ID = '21c087eb-2517-436e-9e52-80a9455ea749'; // System Administrator

type PdfGroup =
  | 'Management Staff'
  | 'Support Staff'
  | 'Service Staff'
  | 'Kitchen - Rajasthani'
  | 'Kitchen - Indian'
  | 'Cultural Staff'
  | 'Housekeeping Staff';

interface PdfPayrollRow {
  pdfGroup: PdfGroup;
  name: string;
  designation: string;
  monthlySalary: number;
  sepGross: number;
  sepPaid: number;
  octGross: number;
  octPaid: number;
  // Resolution strategy
  petpoojaEmpId?: number;
  histCode?: string;
  isContractorAggregate?: boolean;
  contractorName?: string;
  deptName: string;
  teamName: string;
  roleName: string;
}

const PDF_PAYROLL_ROWS: PdfPayrollRow[] = [
  // ==================== 1. Management Staff (6) ====================
  { pdfGroup: 'Management Staff', name: 'Yogesh', designation: 'Manager', monthlySalary: 30000, sepGross: 34000, sepPaid: 34000, octGross: 33871, octPaid: 20000, petpoojaEmpId: 10, deptName: 'Accounts & Admin', teamName: 'Management', roleName: 'Restaurant Manager' },
  { pdfGroup: 'Management Staff', name: 'Sunil Kumar', designation: 'Assistant Manager', monthlySalary: 30000, sepGross: 21000, sepPaid: 21000, octGross: 0, octPaid: 0, histCode: 'HIST-MGT-01', deptName: 'Accounts & Admin', teamName: 'Management', roleName: 'Manager' },
  { pdfGroup: 'Management Staff', name: 'Shivam', designation: 'Cashier', monthlySalary: 15000, sepGross: 0, sepPaid: 0, octGross: 3387, octPaid: 3387, histCode: 'HIST-MGT-02', deptName: 'Accounts & Admin', teamName: 'Management', roleName: 'Cashier' },
  { pdfGroup: 'Management Staff', name: 'Ajay Singh Tomar', designation: 'Cashier', monthlySalary: 20000, sepGross: 22667, sepPaid: 22667, octGross: 20000, octPaid: 10000, petpoojaEmpId: 5, deptName: 'Accounts & Admin', teamName: 'Management', roleName: 'Cashier' },
  { pdfGroup: 'Management Staff', name: 'Shubham', designation: 'Cashier', monthlySalary: 10000, sepGross: 3667, sepPaid: 3667, octGross: 6774, octPaid: 2774, petpoojaEmpId: 6, deptName: 'Accounts & Admin', teamName: 'Management', roleName: 'Cashier' },
  { pdfGroup: 'Management Staff', name: 'Rahul Kumar', designation: 'Accountant', monthlySalary: 15000, sepGross: 0, sepPaid: 0, octGross: 2419, octPaid: 2419, histCode: 'HIST-MGT-03', deptName: 'Accounts & Admin', teamName: 'Management', roleName: 'Cashier' },

  // ==================== 2. Support Staff (10) ====================
  { pdfGroup: 'Support Staff', name: 'Vijendar Singh', designation: 'Driver', monthlySalary: 18000, sepGross: 17400, sepPaid: 17400, octGross: 20323, octPaid: 10323, petpoojaEmpId: 79, deptName: 'Security', teamName: 'Security Personnel', roleName: 'Security Guard' },
  { pdfGroup: 'Support Staff', name: 'Ghotam', designation: 'Bouncer', monthlySalary: 21000, sepGross: 14700, sepPaid: 14700, octGross: 0, octPaid: 0, histCode: 'HIST-SUP-01', deptName: 'Security', teamName: 'Security Personnel', roleName: 'Security Guard' },
  { pdfGroup: 'Support Staff', name: 'Akash', designation: 'Bouncer', monthlySalary: 21000, sepGross: 14000, sepPaid: 14000, octGross: 0, octPaid: 0, histCode: 'HIST-SUP-02', deptName: 'Security', teamName: 'Security Personnel', roleName: 'Security Guard' },
  { pdfGroup: 'Support Staff', name: 'Ravi', designation: 'Storekeeper', monthlySalary: 14000, sepGross: 9333, sepPaid: 9333, octGross: 14452, octPaid: 14452, petpoojaEmpId: 81, deptName: 'Stores & Inventory', teamName: 'Central Store', roleName: 'Storekeeper' },
  { pdfGroup: 'Support Staff', name: 'Rahul Jaiswal', designation: 'Storekeeper', monthlySalary: 15000, sepGross: 16000, sepPaid: 16000, octGross: 13548, octPaid: 5000, petpoojaEmpId: 83, deptName: 'Stores & Inventory', teamName: 'Central Store', roleName: 'Storekeeper' },
  { pdfGroup: 'Support Staff', name: 'Kartik', designation: 'Guard', monthlySalary: 14000, sepGross: 9800, sepPaid: 9800, octGross: 8581, octPaid: 8581, histCode: 'HIST-SUP-03', deptName: 'Security', teamName: 'Security Personnel', roleName: 'Security Guard' },
  { pdfGroup: 'Support Staff', name: 'Sanjeev (Guard)', designation: 'Guard', monthlySalary: 14000, sepGross: 11200, sepPaid: 11200, octGross: 8581, octPaid: 8581, histCode: 'HIST-SUP-04', deptName: 'Security', teamName: 'Security Personnel', roleName: 'Security Guard' },
  { pdfGroup: 'Support Staff', name: 'Sonu', designation: 'Electrician', monthlySalary: 18000, sepGross: 1200, sepPaid: 1200, octGross: 13355, octPaid: 13355, petpoojaEmpId: 75, deptName: 'Accounts & Admin', teamName: 'Management', roleName: 'Electrician' },
  { pdfGroup: 'Support Staff', name: 'Pintu', designation: 'Guard', monthlySalary: 12000, sepGross: 12800, sepPaid: 12800, octGross: 13355, octPaid: 5000, histCode: 'HIST-SUP-05', deptName: 'Security', teamName: 'Security Personnel', roleName: 'Security Guard' },
  { pdfGroup: 'Support Staff', name: 'Manjeet', designation: 'Pan', monthlySalary: 13500, sepGross: 0, sepPaid: 0, octGross: 13500, octPaid: 0, petpoojaEmpId: 72, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Paan & Barf Gola' },

  // ==================== 3. Service Staff (29) ====================
  { pdfGroup: 'Service Staff', name: 'Rameshwar', designation: 'Captain', monthlySalary: 18000, sepGross: 20400, sepPaid: 20400, octGross: 19161, octPaid: 19161, petpoojaEmpId: 56, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Bain Marie' },
  { pdfGroup: 'Service Staff', name: 'Amit', designation: 'Captain', monthlySalary: 18000, sepGross: 13200, sepPaid: 13200, octGross: 17419, octPaid: 17419, petpoojaEmpId: 7, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Service Captain' },
  { pdfGroup: 'Service Staff', name: 'Vivek', designation: 'Captain', monthlySalary: 18000, sepGross: 17400, sepPaid: 17400, octGross: 15097, octPaid: 15097, petpoojaEmpId: 32, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Service Captain' },
  { pdfGroup: 'Service Staff', name: 'Devi Singh', designation: 'Captain', monthlySalary: 18000, sepGross: 8100, sepPaid: 8100, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-01', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Service Captain' },
  { pdfGroup: 'Service Staff', name: 'Suresh', designation: 'Captain', monthlySalary: 18000, sepGross: 3000, sepPaid: 3000, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-02', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Service Captain' },
  { pdfGroup: 'Service Staff', name: 'Ishwar', designation: 'Captain', monthlySalary: 18000, sepGross: 16800, sepPaid: 16800, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-03', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Service Captain' },
  { pdfGroup: 'Service Staff', name: 'Suresh 2', designation: 'Waiter', monthlySalary: 15000, sepGross: 2500, sepPaid: 2500, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-04', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Kamal', designation: 'Waiter', monthlySalary: 15000, sepGross: 2500, sepPaid: 2500, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-05', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Sunny', designation: 'Waiter', monthlySalary: 15000, sepGross: 1500, sepPaid: 1500, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-06', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Anil (Waiter)', designation: 'Waiter', monthlySalary: 15000, sepGross: 1500, sepPaid: 1500, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-07', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Vishes', designation: 'Waiter', monthlySalary: 15000, sepGross: 1500, sepPaid: 1500, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-08', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Rosan (Waiter)', designation: 'Waiter', monthlySalary: 15000, sepGross: 1000, sepPaid: 1000, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-09', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Arjun (Waiter)', designation: 'Waiter', monthlySalary: 15000, sepGross: 1000, sepPaid: 1000, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-10', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Raju Singh', designation: 'Waiter', monthlySalary: 15000, sepGross: 8250, sepPaid: 8250, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-11', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Harsh', designation: 'Waiter', monthlySalary: 15000, sepGross: 4000, sepPaid: 4000, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-12', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Banti', designation: 'Waiter', monthlySalary: 15000, sepGross: 1500, sepPaid: 1500, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-13', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Rajesh', designation: 'Waiter', monthlySalary: 15000, sepGross: 1500, sepPaid: 1500, octGross: 0, octPaid: 0, histCode: 'HIST-SVC-14', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Raja', designation: 'Waiter', monthlySalary: 15000, sepGross: 2000, sepPaid: 2000, octGross: 14274, octPaid: 14274, petpoojaEmpId: 9, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Kapil', designation: 'Waiter', monthlySalary: 15000, sepGross: 7500, sepPaid: 7500, octGross: 12339, octPaid: 12339, petpoojaEmpId: 27, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Ajay', designation: 'Waiter', monthlySalary: 15000, sepGross: 7500, sepPaid: 7500, octGross: 12823, octPaid: 6500, petpoojaEmpId: 26, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Lokesh (Waiter)', designation: 'Waiter', monthlySalary: 15000, sepGross: 9000, sepPaid: 9000, octGross: 6532, octPaid: 6532, histCode: 'HIST-SVC-15', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Mohd. Akil', designation: 'Waiter', monthlySalary: 15000, sepGross: 12000, sepPaid: 12000, octGross: 12581, octPaid: 12581, petpoojaEmpId: 73, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Sunil (Waiter)', designation: 'Waiter', monthlySalary: 15000, sepGross: 15000, sepPaid: 15000, octGross: 15000, octPaid: 15000, histCode: 'HIST-SVC-16', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Rajendar', designation: 'Waiter', monthlySalary: 15000, sepGross: 15000, sepPaid: 15000, octGross: 8710, octPaid: 8710, histCode: 'HIST-SVC-17', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Yogendar', designation: 'Waiter', monthlySalary: 15000, sepGross: 7500, sepPaid: 7500, octGross: 6532, octPaid: 6532, petpoojaEmpId: 31, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Neeraj Gupta', designation: 'Waiter', monthlySalary: 15000, sepGross: 5250, sepPaid: 5250, octGross: 10403, octPaid: 10403, petpoojaEmpId: 30, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Brampal', designation: 'Waiter', monthlySalary: 12000, sepGross: 10500, sepPaid: 10500, octGross: 9677, octPaid: 10675, petpoojaEmpId: 55, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Helper' },
  { pdfGroup: 'Service Staff', name: 'Sanjeev (Waiter)', designation: 'Waiter', monthlySalary: 15000, sepGross: 2000, sepPaid: 2000, octGross: 6048, octPaid: 0, histCode: 'HIST-SVC-18', deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },
  { pdfGroup: 'Service Staff', name: 'Jeevan', designation: 'Waiter', monthlySalary: 15000, sepGross: 0, sepPaid: 0, octGross: 1452, octPaid: 1452, petpoojaEmpId: 87, deptName: 'Service & Beverage', teamName: 'Maharaja Hall', roleName: 'Waiter' },

  // ==================== 4. Kitchen - Rajasthani (13) ====================
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Gajendar', designation: 'Head Maharaj', monthlySalary: 25000, sepGross: 23750, sepPaid: 23750, octGross: 12500, octPaid: 0, petpoojaEmpId: 47, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Shelendar', designation: 'Maharaj', monthlySalary: 25000, sepGross: 24583, sepPaid: 24583, octGross: 15323, octPaid: 0, petpoojaEmpId: 48, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Samarjeet', designation: 'Maharaj', monthlySalary: 25000, sepGross: 24583, sepPaid: 24583, octGross: 0, octPaid: 0, histCode: 'HIST-RAJ-01', deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Shibu', designation: 'Maharaj', monthlySalary: 25000, sepGross: 24583, sepPaid: 24583, octGross: 0, octPaid: 0, histCode: 'HIST-RAJ-02', deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Nikhil', designation: 'Maharaj', monthlySalary: 25000, sepGross: 7500, sepPaid: 0, octGross: 0, octPaid: 0, histCode: 'HIST-RAJ-03', deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Shivanshu', designation: 'Maharaj', monthlySalary: 25000, sepGross: 0, sepPaid: 0, octGross: 15323, octPaid: 0, petpoojaEmpId: 49, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Anil', designation: 'Maharaj', monthlySalary: 25000, sepGross: 0, sepPaid: 0, octGross: 15323, octPaid: 0, petpoojaEmpId: 50, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Mukesh 1', designation: 'Maharaj', monthlySalary: 25000, sepGross: 25000, sepPaid: 25000, octGross: 24597, octPaid: 0, petpoojaEmpId: 41, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Head Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Mukesh 2', designation: 'Maharaj', monthlySalary: 25000, sepGross: 25000, sepPaid: 25000, octGross: 24597, octPaid: 0, histCode: 'HIST-RAJ-04', deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Arjun', designation: 'Maharaj', monthlySalary: 25000, sepGross: 25000, sepPaid: 24500, octGross: 24597, octPaid: 0, petpoojaEmpId: 43, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Manju', designation: 'Maharaj', monthlySalary: 25000, sepGross: 25000, sepPaid: 22000, octGross: 24597, octPaid: 0, petpoojaEmpId: 42, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Kelash', designation: 'Maharaj', monthlySalary: 25000, sepGross: 25000, sepPaid: 25000, octGross: 24597, octPaid: 0, histCode: 'HIST-RAJ-05', deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },
  { pdfGroup: 'Kitchen - Rajasthani', name: 'Mohit Saini (Maharaj)', designation: 'Maharaj', monthlySalary: 25000, sepGross: 20000, sepPaid: 0, octGross: 12903, octPaid: 0, petpoojaEmpId: 44, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Maharaj' },

  // ==================== 5. Kitchen - Indian (18) ====================
  { pdfGroup: 'Kitchen - Indian', name: 'Deepak', designation: 'Chef', monthlySalary: 45000, sepGross: 45000, sepPaid: 45000, octGross: 49355, octPaid: 49355, petpoojaEmpId: 11, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Head Chef - Indian' },
  { pdfGroup: 'Kitchen - Indian', name: 'Surjeet', designation: 'Indian Helper', monthlySalary: 17000, sepGross: 19267, sepPaid: 19267, octGross: 1097, octPaid: 1097, histCode: 'HIST-IND-01', deptName: 'Kitchen & Production', teamName: 'North Indian Kitchen', roleName: 'Cook' },
  { pdfGroup: 'Kitchen - Indian', name: 'Lokendar', designation: 'Indian Chef Helper II', monthlySalary: 17000, sepGross: 19267, sepPaid: 19267, octGross: 1097, octPaid: 1097, histCode: 'HIST-IND-02', deptName: 'Kitchen & Production', teamName: 'North Indian Kitchen', roleName: 'Cook' },
  { pdfGroup: 'Kitchen - Indian', name: 'Rahul (Kitchen)', designation: 'Chef Commi II', monthlySalary: 17000, sepGross: 19267, sepPaid: 19267, octGross: 1097, octPaid: 1097, histCode: 'HIST-IND-03', deptName: 'Kitchen & Production', teamName: 'North Indian Kitchen', roleName: 'Cook' },
  { pdfGroup: 'Kitchen - Indian', name: 'Mohit 1', designation: 'Tandoor Helper', monthlySalary: 14000, sepGross: 13767, sepPaid: 13767, octGross: 15806, octPaid: 5000, petpoojaEmpId: 24, deptName: 'Kitchen & Production', teamName: 'Maharaja Hall', roleName: 'Helper' },
  { pdfGroup: 'Kitchen - Indian', name: 'Mohit Saini (Helper)', designation: 'Helper', monthlySalary: 17000, sepGross: 1700, sepPaid: 1700, octGross: 0, octPaid: 0, histCode: 'HIST-IND-04', deptName: 'Kitchen & Production', teamName: 'North Indian Kitchen', roleName: 'Cook' },
  { pdfGroup: 'Kitchen - Indian', name: 'Sagar', designation: 'Tandoor Commi II', monthlySalary: 16000, sepGross: 17333, sepPaid: 17333, octGross: 13935, octPaid: 13935, petpoojaEmpId: 17, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Tandoor Chef' },
  { pdfGroup: 'Kitchen - Indian', name: 'Sumit Kitchen', designation: 'Tandoor Commi I', monthlySalary: 25000, sepGross: 28333, sepPaid: 28333, octGross: 28226, octPaid: 10000, petpoojaEmpId: 16, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Tandoor Chef' },
  { pdfGroup: 'Kitchen - Indian', name: 'Vinesh', designation: 'Tandoor Helper', monthlySalary: 14000, sepGross: 15867, sepPaid: 15867, octGross: 15806, octPaid: 5000, petpoojaEmpId: 13, deptName: 'Kitchen & Production', teamName: 'Maharaja Hall', roleName: 'Helper' },
  { pdfGroup: 'Kitchen - Indian', name: 'Raman', designation: 'Tandoor Helper', monthlySalary: 16000, sepGross: 18133, sepPaid: 18133, octGross: 11355, octPaid: 3000, petpoojaEmpId: 18, deptName: 'Kitchen & Production', teamName: 'Maharaja Hall', roleName: 'Helper' },
  { pdfGroup: 'Kitchen - Indian', name: 'Kishanchand', designation: 'Chinese Head', monthlySalary: 25000, sepGross: 28333, sepPaid: 28333, octGross: 28226, octPaid: 28226, petpoojaEmpId: 20, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Head Chef – Chinese' },
  { pdfGroup: 'Kitchen - Indian', name: 'Neeraj (Pantry)', designation: 'Pantry', monthlySalary: 18000, sepGross: 22200, sepPaid: 22200, octGross: 14806, octPaid: 14806, petpoojaEmpId: 12, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Continental Chef' },
  { pdfGroup: 'Kitchen - Indian', name: 'Brijpal', designation: 'Indian Chef', monthlySalary: 28000, sepGross: 33600, sepPaid: 33600, octGross: 32516, octPaid: 32516, petpoojaEmpId: 14, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Head Chef - Indian' },
  { pdfGroup: 'Kitchen - Indian', name: 'Devraj', designation: 'Indian Helper', monthlySalary: 18000, sepGross: 16800, sepPaid: 16800, octGross: 19161, octPaid: 19161, petpoojaEmpId: 22, deptName: 'Kitchen & Production', teamName: 'Maharaja Hall', roleName: 'Helper' },
  { pdfGroup: 'Kitchen - Indian', name: 'Mohan', designation: 'Helper', monthlySalary: 18000, sepGross: 19200, sepPaid: 19200, octGross: 19742, octPaid: 19742, petpoojaEmpId: 19, deptName: 'Kitchen & Production', teamName: 'Maharaja Hall', roleName: 'Helper' },
  { pdfGroup: 'Kitchen - Indian', name: 'Narbeen', designation: 'Tandoor II', monthlySalary: 19000, sepGross: 18367, sepPaid: 18367, octGross: 17774, octPaid: 17774, petpoojaEmpId: 15, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Tandoor Chef' },
  { pdfGroup: 'Kitchen - Indian', name: 'Kosendar Shrama', designation: 'Pantry', monthlySalary: 18000, sepGross: 13200, sepPaid: 13200, octGross: 15387, octPaid: 15387, petpoojaEmpId: 21, deptName: 'Kitchen & Production', teamName: 'Beverage & Juice Section', roleName: 'Continental Chef' },
  { pdfGroup: 'Kitchen - Indian', name: 'Ashish', designation: 'Kitchen Helper', monthlySalary: 18000, sepGross: 0, sepPaid: 0, octGross: 15677, octPaid: 15677, petpoojaEmpId: 23, deptName: 'Kitchen & Production', teamName: 'Maharaja Hall', roleName: 'Helper' },

  // ==================== 6. Cultural Staff (28) ====================
  { pdfGroup: 'Cultural Staff', name: 'Afsrali', designation: 'Magician', monthlySalary: 10000, sepGross: 9333, sepPaid: 9333, octGross: 10000, octPaid: 17000, petpoojaEmpId: 68, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Magician' },
  { pdfGroup: 'Cultural Staff', name: 'Dinesh Joshi', designation: 'Pandit', monthlySalary: 0, sepGross: 0, sepPaid: 0, octGross: 0, octPaid: 0, petpoojaEmpId: 95, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Pandit / Jyotish' },
  { pdfGroup: 'Cultural Staff', name: 'Rohan joshi', designation: 'Pandit', monthlySalary: 0, sepGross: 0, sepPaid: 0, octGross: 0, octPaid: 0, petpoojaEmpId: 77, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Pandit / Jyotish' },
  { pdfGroup: 'Cultural Staff', name: 'Roshan (Kalbeliya)', designation: 'Kalbeliya', monthlySalary: 12000, sepGross: 3600, sepPaid: 3600, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-01', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Bhopa / Folk Performer' },
  { pdfGroup: 'Cultural Staff', name: 'Naina (Kalbeliya)', designation: 'Kalbeliya', monthlySalary: 12000, sepGross: 3600, sepPaid: 3600, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-02', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Bhopa / Folk Performer' },
  { pdfGroup: 'Cultural Staff', name: 'Rekha', designation: 'Kalbeliya', monthlySalary: 12000, sepGross: 3600, sepPaid: 2800, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-03', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Bhopa / Folk Performer' },
  { pdfGroup: 'Cultural Staff', name: 'Sandeep', designation: 'Kalbeliya', monthlySalary: 12000, sepGross: 3600, sepPaid: 0, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-04', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Bhopa / Folk Performer' },
  { pdfGroup: 'Cultural Staff', name: 'Pappunath', designation: 'Kalbeliya', monthlySalary: 12000, sepGross: 3600, sepPaid: 0, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-05', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Bhopa / Folk Performer' },
  { pdfGroup: 'Cultural Staff', name: 'Arjun (Been - Sep)', designation: 'Been', monthlySalary: 15000, sepGross: 14000, sepPaid: 14000, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-06', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Brijesh', designation: 'Been', monthlySalary: 15000, sepGross: 14000, sepPaid: 14000, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-07', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Nepal', designation: 'Been', monthlySalary: 15000, sepGross: 14000, sepPaid: 14000, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-08', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Akash (Been)', designation: 'Been', monthlySalary: 15000, sepGross: 13500, sepPaid: 13500, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-09', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Dhanesh', designation: 'Been', monthlySalary: 15000, sepGross: 9500, sepPaid: 9500, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-10', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Rohitash Nath', designation: 'Been', monthlySalary: 15000, sepGross: 0, sepPaid: 0, octGross: 12097, octPaid: 10000, histCode: 'HIST-CUL-11', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Amit (Been)', designation: 'Been', monthlySalary: 15000, sepGross: 14000, sepPaid: 14000, octGross: 14516, octPaid: 0, petpoojaEmpId: 64, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Sumit (Been)', designation: 'Been', monthlySalary: 15000, sepGross: 14000, sepPaid: 14000, octGross: 14516, octPaid: 0, petpoojaEmpId: 89, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Raj', designation: 'Been', monthlySalary: 15000, sepGross: 0, sepPaid: 0, octGross: 15000, octPaid: 0, petpoojaEmpId: 61, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Lakhan', designation: 'Been', monthlySalary: 15000, sepGross: 0, sepPaid: 0, octGross: 14516, octPaid: 0, histCode: 'HIST-CUL-12', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Arjun (Been - Oct)', designation: 'Been', monthlySalary: 15000, sepGross: 0, sepPaid: 0, octGross: 10161, octPaid: 0, petpoojaEmpId: 88, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Jeet', designation: 'Been', monthlySalary: 15000, sepGross: 0, sepPaid: 0, octGross: 9677, octPaid: 0, petpoojaEmpId: 66, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Been Party' },
  { pdfGroup: 'Cultural Staff', name: 'Ajay (Champi)', designation: 'Champi malish', monthlySalary: 8000, sepGross: 2133, sepPaid: 2133, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-13', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Head Massage Therapist' },
  { pdfGroup: 'Cultural Staff', name: 'Mukesh (Dhol)', designation: 'Dhol', monthlySalary: 10000, sepGross: 3333, sepPaid: 2000, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-14', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Dhol Player' },
  { pdfGroup: 'Cultural Staff', name: 'Mahaveer', designation: 'Puppet show', monthlySalary: 8000, sepGross: 6933, sepPaid: 6933, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-15', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Puppet Show Artist' },
  { pdfGroup: 'Cultural Staff', name: 'Sameer', designation: 'Puppet show', monthlySalary: 8000, sepGross: 0, sepPaid: 0, octGross: 4903, octPaid: 0, petpoojaEmpId: 69, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Dhol Player' },
  { pdfGroup: 'Cultural Staff', name: 'Rahul (Puppet)', designation: 'Puppet show', monthlySalary: 8000, sepGross: 7200, sepPaid: 7200, octGross: 4903, octPaid: 0, petpoojaEmpId: 71, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Puppet Show Artist' },
  { pdfGroup: 'Cultural Staff', name: 'Naina (Mehandi)', designation: 'Mehandi', monthlySalary: 8000, sepGross: 7200, sepPaid: 7200, octGross: 4903, octPaid: 0, petpoojaEmpId: 70, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Mehendi Artist' },
  { pdfGroup: 'Cultural Staff', name: 'Hariram', designation: 'Bhopa', monthlySalary: 10000, sepGross: 9333, sepPaid: 9333, octGross: 6129, octPaid: 0, petpoojaEmpId: 60, deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Bhopa / Folk Performer' },
  { pdfGroup: 'Cultural Staff', name: 'Rosan (Pandit)', designation: 'Pandit', monthlySalary: 0, sepGross: 0, sepPaid: 0, octGross: 0, octPaid: 0, histCode: 'HIST-CUL-16', deptName: 'Performances & Activities', teamName: 'Cultural Troupe', roleName: 'Pandit / Jyotish' },

  // ==================== 7. Housekeeping Staff - Rinku Contractor (7) ====================
  { pdfGroup: 'Housekeeping Staff', name: 'Hk Day', designation: 'Contractor Shift (Rinku)', monthlySalary: 14000, sepGross: 53200, sepPaid: 53200, octGross: 25742, octPaid: 25742, histCode: 'RINKU-HK-DAY', isContractorAggregate: true, contractorName: 'Rinku', deptName: 'Housekeeping', teamName: 'Housekeeping & Hygiene', roleName: 'Housekeeping Attendant' },
  { pdfGroup: 'Housekeeping Staff', name: 'HK Night', designation: 'Contractor Shift (Rinku)', monthlySalary: 14000, sepGross: 52267, sepPaid: 52267, octGross: 27097, octPaid: 13758, histCode: 'RINKU-HK-NIGHT', isContractorAggregate: true, contractorName: 'Rinku', deptName: 'Housekeeping', teamName: 'Housekeeping & Hygiene', roleName: 'Housekeeping Attendant' },
  { pdfGroup: 'Housekeeping Staff', name: 'UT Day', designation: 'Contractor Shift (Rinku)', monthlySalary: 14000, sepGross: 47133, sepPaid: 47133, octGross: 32065, octPaid: 22000, histCode: 'RINKU-UT-DAY', isContractorAggregate: true, contractorName: 'Rinku', deptName: 'Housekeeping', teamName: 'Housekeeping & Hygiene', roleName: 'Utensil Cleaning Staff' },
  { pdfGroup: 'Housekeeping Staff', name: 'UT Night', designation: 'Contractor Shift (Rinku)', monthlySalary: 14000, sepGross: 43400, sepPaid: 43400, octGross: 39290, octPaid: 13000, histCode: 'RINKU-UT-NIGHT', isContractorAggregate: true, contractorName: 'Rinku', deptName: 'Housekeeping', teamName: 'Housekeeping & Hygiene', roleName: 'Utensil Cleaning Staff' },
  { pdfGroup: 'Housekeeping Staff', name: 'Helper', designation: 'Contractor Shift (Rinku)', monthlySalary: 14000, sepGross: 17267, sepPaid: 17267, octGross: 17613, octPaid: 16000, histCode: 'RINKU-HELPER', isContractorAggregate: true, contractorName: 'Rinku', deptName: 'Housekeeping', teamName: 'Housekeeping & Hygiene', roleName: 'Housekeeping Attendant' },
  { pdfGroup: 'Housekeeping Staff', name: 'Wiping & Kitchen Cleaning', designation: 'Contractor Shift (Rinku)', monthlySalary: 14000, sepGross: 18433, sepPaid: 18433, octGross: 14000, octPaid: 14000, histCode: 'RINKU-WIPING', isContractorAggregate: true, contractorName: 'Rinku', deptName: 'Housekeeping', teamName: 'Housekeeping & Hygiene', roleName: 'Wiping Staff' },
  { pdfGroup: 'Housekeeping Staff', name: 'Toilet M+F', designation: 'Contractor Shift (Rinku)', monthlySalary: 14000, sepGross: 0, sepPaid: 0, octGross: 26645, octPaid: 0, histCode: 'RINKU-TOILET-MF', isContractorAggregate: true, contractorName: 'Rinku', deptName: 'Housekeeping', teamName: 'Housekeeping & Hygiene', roleName: 'Housekeeping Attendant' },
];

const EXPECTED_GROUP_TOTALS: Record<
  PdfGroup,
  { rows: number; sepGross: number; sepPaid: number; octGross: number; octPaid: number }
> = {
  'Management Staff': { rows: 6, sepGross: 81334, sepPaid: 81334, octGross: 66451, octPaid: 38580 },
  'Support Staff': { rows: 10, sepGross: 106433, sepPaid: 106433, octGross: 105695, octPaid: 65292 },
  'Service Staff': { rows: 29, sepGross: 198900, sepPaid: 198900, octGross: 168048, octPaid: 156675 },
  'Kitchen - Rajasthani': { rows: 13, sepGross: 249999, sepPaid: 218999, octGross: 194357, octPaid: 0 },
  'Kitchen - Indian': { rows: 18, sepGross: 349634, sepPaid: 349634, octGross: 301063, octPaid: 252870 },
  'Cultural Staff': { rows: 28, sepGross: 156465, sepPaid: 147132, octGross: 121321, octPaid: 27000 },
  'Housekeeping Staff': { rows: 7, sepGross: 231700, sepPaid: 231700, octGross: 182452, octPaid: 104500 },
};

function assertPdfDatasetTotals(): void {
  if (PDF_PAYROLL_ROWS.length !== 111) {
    throw new Error(`Expected 111 PDF rows, got ${PDF_PAYROLL_ROWS.length}`);
  }
  const seenKeys = new Set<string>();
  let totalSepG = 0;
  let totalSepP = 0;
  let totalOctG = 0;
  let totalOctP = 0;

  for (const [grp, exp] of Object.entries(EXPECTED_GROUP_TOTALS) as Array<[PdfGroup, any]>) {
    const subset = PDF_PAYROLL_ROWS.filter((r) => r.pdfGroup === grp);
    const sepG = subset.reduce((s, r) => s + r.sepGross, 0);
    const sepP = subset.reduce((s, r) => s + r.sepPaid, 0);
    const octG = subset.reduce((s, r) => s + r.octGross, 0);
    const octP = subset.reduce((s, r) => s + r.octPaid, 0);
    if (
      subset.length !== exp.rows ||
      sepG !== exp.sepGross ||
      sepP !== exp.sepPaid ||
      octG !== exp.octGross ||
      octP !== exp.octPaid
    ) {
      throw new Error(
        `Group ${grp} mismatch: got (${subset.length}, ${sepG}, ${sepP}, ${octG}, ${octP}) vs expected (${exp.rows}, ${exp.sepGross}, ${exp.sepPaid}, ${exp.octGross}, ${exp.octPaid})`
      );
    }
    totalSepG += sepG;
    totalSepP += sepP;
    totalOctG += octG;
    totalOctP += octP;
  }

  for (const r of PDF_PAYROLL_ROWS) {
    const key = r.petpoojaEmpId ? `PP:${r.petpoojaEmpId}` : `CODE:${r.histCode}`;
    if (!r.petpoojaEmpId && !r.histCode) {
      throw new Error(`PDF row ${r.name} has neither petpoojaEmpId nor histCode`);
    }
    if (seenKeys.has(key)) {
      throw new Error(`Duplicate employee key in PDF_PAYROLL_ROWS: ${key}`);
    }
    seenKeys.add(key);
  }

  if (
    totalSepG !== 1374465 ||
    totalSepP !== 1334132 ||
    totalOctG !== 1139387 ||
    totalOctP !== 644917 ||
    totalSepG + totalOctG - (totalSepP + totalOctP) !== 534803
  ) {
    throw new Error(`Grand total mismatch: Sep=${totalSepG}/${totalSepP}, Oct=${totalOctG}/${totalOctP}`);
  }
  console.log('✓ Pre-flight assertion passed: all 111 PDF rows & 7 groups tie 100% to ₹5,34,803.');
}

interface OrgMasterMaps {
  deptByName: Map<string, string>;
  teamByName: Map<string, string>;
  roleByTeamAndName: Map<string, string>;
  roleByName: Map<string, string>;
}

async function loadOrgMasters(admin: ReturnType<typeof createAdminClient>): Promise<OrgMasterMaps> {
  const [{ data: depts }, { data: teams }, { data: roles }] = await Promise.all([
    admin.from('departments').select('id, name'),
    admin.from('teams').select('id, name'),
    admin.from('employee_roles').select('id, name, team_id'),
  ]);
  const deptByName = new Map<string, string>((depts || []).map((d: any) => [d.name, d.id]));
  const teamByName = new Map<string, string>((teams || []).map((t: any) => [t.name, t.id]));
  const roleByTeamAndName = new Map<string, string>();
  const roleByName = new Map<string, string>();
  for (const r of roles || []) {
    roleByTeamAndName.set(`${r.team_id}|${r.name}`, r.id);
    if (!roleByName.has(r.name)) roleByName.set(r.name, r.id);
  }
  return { deptByName, teamByName, roleByTeamAndName, roleByName };
}

function resolveOrgIds(org: OrgMasterMaps, deptName: string, teamName: string, roleName: string) {
  const department_id = org.deptByName.get(deptName) || null;
  const team_id = org.teamByName.get(teamName) || null;
  const role_id =
    (team_id ? org.roleByTeamAndName.get(`${team_id}|${roleName}`) : null) ||
    org.roleByName.get(roleName) ||
    null;
  return { department_id, team_id, role_id };
}

async function runStep1SepOctReconciliation(
  admin: ReturnType<typeof createAdminClient>,
  org: OrgMasterMaps
): Promise<void> {
  console.log('\n--- STEP 1: Sep-Oct 2026 PDF Payroll Reconciliation ---');

  // 1a. Load existing employees
  const existingEmps = await fetchAllRows<any>(() =>
    admin.from('employees').select('*').order('id', { ascending: true })
  );
  const byPetpoojaId = new Map<number, any>();
  const byCode = new Map<string, any>();
  for (const e of existingEmps) {
    if (e.petpooja_emp_id !== null && e.petpooja_emp_id !== undefined) {
      byPetpoojaId.set(Number(e.petpooja_emp_id), e);
    }
    if (e.employee_code) {
      byCode.set(String(e.employee_code), e);
    }
  }

  // Ensure Bhrampal (55) = 12000, Ashish (23) = 18000, Exempt IDs 1..4
  for (const [ppId, targetSal] of [
    [55, 12000],
    [23, 18000],
  ] as const) {
    const emp = byPetpoojaId.get(ppId);
    if (emp && Number(emp.monthly_salary) !== targetSal) {
      const { error } = await admin
        .from('employees')
        .update({ monthly_salary: targetSal })
        .eq('id', emp.id);
      if (error) throw new Error(`Failed updating salary for pp=${ppId}: ${error.message}`);
    }
  }

  // 1b. Resolve or create all 111 employee rows
  const resolvedEmpIdByPdfRow = new Map<PdfPayrollRow, string>();
  const touchedEmployeeIds = new Set<string>();

  for (const row of PDF_PAYROLL_ROWS) {
    let emp: any = null;
    if (row.petpoojaEmpId !== undefined) {
      emp = byPetpoojaId.get(row.petpoojaEmpId);
      if (!emp) {
        throw new Error(`Expected existing employee with petpooja_emp_id=${row.petpoojaEmpId} (${row.name}) not found.`);
      }
      if (!emp.designation && row.designation) {
        await admin.from('employees').update({ designation: row.designation }).eq('id', emp.id);
      }
    } else if (row.histCode) {
      emp = byCode.get(row.histCode);
      const { department_id, team_id, role_id } = resolveOrgIds(org, row.deptName, row.teamName, row.roleName);
      if (!emp) {
        const isContractor = Boolean(row.isContractorAggregate);
        const leavingDate = isContractor
          ? null
          : row.octGross > 0 || row.octPaid > 0
          ? '2026-10-31'
          : '2026-09-30';
        const payload = {
          employee_code: row.histCode,
          petpooja_emp_id: null,
          name: row.name,
          department_id,
          team_id,
          role_id,
          designation: row.designation,
          joining_date: '2026-09-01',
          leaving_date: leavingDate,
          employment_status: isContractor ? 'Active' : 'Left',
          employment_type: isContractor ? 'Contract' : 'Full-Time',
          monthly_salary: row.monthlySalary,
          allotted_weekly_off: 4,
          contractor_name: row.contractorName || null,
          is_contractor_aggregate: isContractor,
          is_attendance_exempt: isContractor,
        };
        const { data: created, error: insErr } = await admin
          .from('employees')
          .insert(payload)
          .select('*')
          .single();
        if (insErr) throw new Error(`Failed creating historical employee ${row.name} (${row.histCode}): ${insErr.message}`);
        emp = created;
        byCode.set(row.histCode, emp);
      }
    }
    resolvedEmpIdByPdfRow.set(row, emp.id);
    touchedEmployeeIds.add(emp.id);
  }

  // 1c. Remove any stale empty/draft 2026-09 or 2026-10 periods (only draft rows, never overwriting closed)
  const { error: delDraftErr } = await admin
    .from('employee_salary_periods')
    .delete()
    .in('salary_month', ['2026-09', '2026-10'])
    .eq('status', 'draft');
  if (delDraftErr) {
    throw new Error(`Failed clearing draft Sep/Oct periods: ${delDraftErr.message}`);
  }

  // 1d. Upsert 2026-09 and 2026-10 closed periods + reconciliation payments
  for (const row of PDF_PAYROLL_ROWS) {
    const employeeId = resolvedEmpIdByPdfRow.get(row)!;
    const isContractor = Boolean(row.isContractorAggregate);

    for (const cfg of [
      {
        salaryMonth: '2026-09',
        daysInMonth: 30,
        gross: row.sepGross,
        paid: row.sepPaid,
        paymentDate: '2026-09-30',
        refNo: 'HIST-RECON-2026-09',
      },
      {
        salaryMonth: '2026-10',
        daysInMonth: 31,
        gross: row.octGross,
        paid: row.octPaid,
        paymentDate: '2026-10-31',
        refNo: 'HIST-RECON-2026-10',
      },
    ]) {
      const perDay = row.monthlySalary > 0 ? Math.round((row.monthlySalary / cfg.daysInMonth) * 100) / 100 : 0;
      const payDays = perDay > 0 ? Math.round((cfg.gross / perDay) * 100) / 100 : 0;
      const closingPending = Math.round((cfg.gross - cfg.paid) * 100) / 100;

      const periodPayload = {
        employee_id: employeeId,
        salary_month: cfg.salaryMonth,
        monthly_salary: row.monthlySalary,
        days_in_month: cfg.daysInMonth,
        present_days: payDays,
        allotted_weekly_off: 0,
        pay_days: payDays,
        per_day_salary: perDay,
        gross_earned_salary: cfg.gross,
        attendance_penalties: 0,
        manual_deductions: 0,
        total_deductions: 0,
        net_earned_salary: cfg.gross,
        previous_pending_salary: 0,
        total_salary_due: cfg.gross,
        closing_pending_salary: closingPending,
        status: 'closed' as const,
        notes: `Historical ${cfg.salaryMonth} payroll reconciliation (PDF)`,
        is_contractor_aggregate: isContractor,
        pdf_group: row.pdfGroup,
      };

      const { data: savedPeriod, error: perErr } = await admin
        .from('employee_salary_periods')
        .upsert(periodPayload, { onConflict: 'employee_id,salary_month' })
        .select('id')
        .single();
      if (perErr || !savedPeriod) {
        throw new Error(`Failed upserting ${cfg.salaryMonth} period for ${row.name}: ${perErr?.message}`);
      }

      // Reconcile payment idempotently using reference_number
      const { data: existingPay, error: paySelErr } = await admin
        .from('employee_salary_payments')
        .select('id, amount')
        .eq('employee_id', employeeId)
        .eq('reference_number', cfg.refNo)
        .maybeSingle();
      if (paySelErr) throw new Error(`Payment lookup error: ${paySelErr.message}`);

      if (cfg.paid > 0) {
        if (!existingPay) {
          const { error: payInsErr } = await admin.from('employee_salary_payments').insert({
            employee_id: employeeId,
            salary_period_id: savedPeriod.id,
            salary_month: cfg.salaryMonth,
            payment_date: cfg.paymentDate,
            amount: cfg.paid,
            payment_method: 'Cash',
            reference_number: cfg.refNo,
            payment_type: 'Salary Payment',
            notes: `Historical ${cfg.salaryMonth} payout (PDF reconciliation)`,
            recorded_by: ADMIN_USER_ID,
          });
          if (payInsErr) throw new Error(`Payment insert failed for ${row.name} (${cfg.salaryMonth}): ${payInsErr.message}`);
        } else if (Number(existingPay.amount) !== cfg.paid) {
          const { error: payUpdErr } = await admin
            .from('employee_salary_payments')
            .update({
              amount: cfg.paid,
              salary_period_id: savedPeriod.id,
              payment_date: cfg.paymentDate,
              updated_by: ADMIN_USER_ID,
            })
            .eq('id', existingPay.id);
          if (payUpdErr) throw new Error(`Payment update failed for ${row.name}: ${payUpdErr.message}`);
        }
      } else if (existingPay) {
        await admin.from('employee_salary_payments').delete().eq('id', existingPay.id);
      }
    }
  }

  // 1e. Run FIFO allocation for all touched employees
  for (const empId of touchedEmployeeIds) {
    const { error: fifoErr } = await admin.rpc('fn_reallocate_employee_salary_fifo', {
      p_employee_id: empId,
    });
    if (fifoErr) throw new Error(`FIFO failed for ${empId}: ${fifoErr.message}`);
  }

  // Verify Sep+Oct SQL sums immediately
  const [sepOctPeriods, sepOctPays] = await Promise.all([
    fetchAllRows<any>(() =>
      admin
        .from('employee_salary_periods')
        .select('employee_id, salary_month, net_earned_salary, paid_amount, pending_balance, status')
        .in('salary_month', ['2026-09', '2026-10'])
        .order('id', { ascending: true })
    ),
    fetchAllRows<any>(() =>
      admin
        .from('employee_salary_payments')
        .select('employee_id, salary_month, amount, unallocated_advance')
        .in('salary_month', ['2026-09', '2026-10'])
        .order('id', { ascending: true })
    ),
  ]);

  const sepNet = Math.round(sepOctPeriods.filter((p) => p.salary_month === '2026-09').reduce((s, p) => s + Number(p.net_earned_salary), 0));
  const sepPaid = Math.round(sepOctPeriods.filter((p) => p.salary_month === '2026-09').reduce((s, p) => s + Number(p.paid_amount), 0));
  const sepPend = Math.round(sepOctPeriods.filter((p) => p.salary_month === '2026-09').reduce((s, p) => s + Number(p.pending_balance), 0));
  const octNet = Math.round(sepOctPeriods.filter((p) => p.salary_month === '2026-10').reduce((s, p) => s + Number(p.net_earned_salary), 0));
  const octPayAmt = Math.round(sepOctPays.filter((p) => p.salary_month === '2026-10').reduce((s, p) => s + Number(p.amount), 0));
  const totalPayAmt = Math.round(sepOctPays.reduce((s, p) => s + Number(p.amount), 0));
  const netCarryBalance = Math.round(sepNet + octNet - totalPayAmt);

  console.log(
    `✓ Sep-Oct reconciled: Sep(${sepNet}/${sepPaid}/${sepPend}), Oct(${octNet}/${octPayAmt}/${octNet - octPayAmt}), Overall(${sepNet + octNet}/${totalPayAmt}/${netCarryBalance})`
  );
  if (sepNet !== 1374465 || sepPaid !== 1334132 || sepPend !== 40333 || octNet !== 1139387 || octPayAmt !== 644917 || netCarryBalance !== 534803) {
    throw new Error('Sep-Oct live DB verification failed!');
  }
}

function mapAttendoDeptDesig(
  org: OrgMasterMaps,
  attDept: string,
  attDesig: string
): { department_id: string | null; team_id: string | null; role_id: string | null; designation: string } {
  const d = attDept.trim();
  const g = attDesig.trim();

  if (/housekeeping/i.test(d)) {
    const role = /utensil/i.test(g)
      ? 'Utensil Cleaning Staff'
      : /wiping/i.test(g)
      ? 'Wiping Staff'
      : /kitchen/i.test(g)
      ? 'Kitchen Cleaning Staff'
      : 'Housekeeping Attendant';
    return {
      ...resolveOrgIds(org, 'Housekeeping', 'Housekeeping & Hygiene', role),
      designation: g || role,
    };
  }
  if (/cultural/i.test(d)) {
    const role = /puppet/i.test(g)
      ? 'Puppet Show Artist'
      : /been/i.test(g)
      ? 'Been Party'
      : /dhol/i.test(g)
      ? 'Dhol Player'
      : /mehandi|mehendi/i.test(g)
      ? 'Mehendi Artist'
      : 'Bhopa / Folk Performer';
    return {
      ...resolveOrgIds(org, 'Performances & Activities', 'Cultural Troupe', role),
      designation: g || role,
    };
  }
  if (/continental/i.test(d) || /continental/i.test(g)) {
    const role = /chef/i.test(g) ? 'Continental Chef' : 'Helper';
    return {
      ...resolveOrgIds(org, 'Kitchen & Production', 'Continental', role),
      designation: g || role,
    };
  }
  if (/tandoor/i.test(d) || /tandoor/i.test(g)) {
    return {
      ...resolveOrgIds(org, 'Kitchen & Production', 'Tandoori Section', 'Tandoor Chef'),
      designation: g || 'Tandoor Chef',
    };
  }
  if (/maharaj/i.test(g)) {
    return {
      ...resolveOrgIds(org, 'Kitchen & Production', 'Beverage & Juice Section', 'Maharaj'),
      designation: g || 'Maharaj',
    };
  }
  if (/kitchen/i.test(d)) {
    return {
      ...resolveOrgIds(org, 'Kitchen & Production', 'North Indian Kitchen', 'Cook'),
      designation: g || 'Helper',
    };
  }
  return {
    ...resolveOrgIds(org, 'Service & Beverage', 'Maharaja Hall', 'Helper'),
    designation: g || 'Helper',
  };
}

async function runStep2AttendoBackfill(
  admin: ReturnType<typeof createAdminClient>,
  org: OrgMasterMaps
): Promise<void> {
  console.log('\n--- STEP 2: Attendo Attendance Master (2026-11-01..2026-11-28 ONLY) ---');

  const buf = fs.readFileSync(FILES.attendo);
  const wb = XLSX.read(buf, { type: 'buffer', raw: false, cellDates: false });
  const sheetName = wb.SheetNames.find((n) => /attendance/i.test(n)) || wb.SheetNames[0];
  const rawRows: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], {
    header: 1,
    defval: '',
    blankrows: false,
  });

  const headers = rawRows[0];
  const rowsByDate = new Map<string, any[][]>();
  const newStaffMeta = new Map<
    number,
    { name: string; dept: string; desig: string; firstDate: string }
  >();

  let skippedNov29 = 0;

  for (let i = 1; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (!row || row.length === 0) continue;
    const empId = parseInt(String(row[0] ?? '').trim(), 10);
    if (isNaN(empId)) continue;

    const isoDate = normalizeDateStringToIso(row[4]);
    if (!isoDate) continue;

    // Guardrail 1: ONLY 2026-11-01 .. 2026-11-28; strictly SKIP 2026-11-29!
    if (isoDate === '2026-11-29' || isoDate < '2026-11-01' || isoDate > '2026-11-28') {
      if (isoDate === '2026-11-29') skippedNov29++;
      continue;
    }

    if (!rowsByDate.has(isoDate)) rowsByDate.set(isoDate, []);
    rowsByDate.get(isoDate)!.push(row);

    if (empId >= 96 && empId <= 117) {
      const cleanName = stripEmployeeStatusSuffix(String(row[1] ?? '').trim());
      const existing = newStaffMeta.get(empId);
      if (!existing || isoDate < existing.firstDate) {
        newStaffMeta.set(empId, {
          name: cleanName,
          dept: String(row[2] ?? '').trim(),
          desig: String(row[3] ?? '').trim(),
          firstDate: isoDate,
        });
      }
    }
  }

  console.log(`Guardrail 1: Skipped ${skippedNov29} rows for 2026-11-29; importing ${rowsByDate.size} completed days (2026-11-01..2026-11-28).`);

  // 2a. Auto-provision missing IDs 96..117 cleanly at monthly_salary = 0
  const existingEmps = await fetchAllRows<any>(() =>
    admin.from('employees').select('*').order('id', { ascending: true })
  );
  const empByPetpoojaId = new Map<number, any>();
  for (const e of existingEmps) {
    if (e.petpooja_emp_id !== null && e.petpooja_emp_id !== undefined) {
      empByPetpoojaId.set(Number(e.petpooja_emp_id), e);
    }
  }

  let provisionedCount = 0;
  for (const [ppId, meta] of Array.from(newStaffMeta.entries()).sort((a, b) => a[0] - b[0])) {
    if (!empByPetpoojaId.has(ppId)) {
      const orgIds = mapAttendoDeptDesig(org, meta.dept, meta.desig);
      const { data: created, error: insErr } = await admin
        .from('employees')
        .insert({
          employee_code: `EMP-${String(ppId).padStart(3, '0')}`,
          petpooja_emp_id: ppId,
          name: meta.name,
          department_id: orgIds.department_id,
          team_id: orgIds.team_id,
          role_id: orgIds.role_id,
          designation: orgIds.designation,
          joining_date: meta.firstDate,
          employment_status: 'Active',
          employment_type: 'Full-Time',
          monthly_salary: 0,
          allotted_weekly_off: 4,
          is_attendance_exempt: false,
          is_contractor_aggregate: false,
          fingerprint_added: true,
        })
        .select('*')
        .single();
      if (insErr) throw new Error(`Failed provisioning pp_id=${ppId}: ${insErr.message}`);
      empByPetpoojaId.set(ppId, created);
      provisionedCount++;
    }
  }
  console.log(`✓ Provisioned ${provisionedCount} new biometric IDs (96..117) at monthly_salary = 0.`);

  // 2b. Clean up any stray attendance / periods for exempt IDs 1..4 & ensure is_attendance_exempt = true
  const exemptIds = [1, 2, 3, 4]
    .map((pp) => empByPetpoojaId.get(pp)?.id)
    .filter(Boolean) as string[];
  if (exemptIds.length > 0) {
    await admin.from('employees').update({ is_attendance_exempt: true }).in('id', exemptIds);
    await admin.from('attendance').delete().in('employee_id', exemptIds);
    await admin.from('employee_salary_periods').delete().in('employee_id', exemptIds);
  }

  // Delete any accidental 2026-11-29 attendance rows if any existed
  await admin.from('attendance').delete().eq('business_date', '2026-11-29');

  // 2c. Import each day 2026-11-01..2026-11-28 via parsePetpoojaAttendanceBuffer + fn_import_biometric_attendance_atomic
  const sortedDates = Array.from(rowsByDate.keys()).sort();
  let importedDays = 0;
  let skippedIdempotentDays = 0;

  for (const bDate of sortedDates) {
    const dayRows = rowsByDate.get(bDate)!;
    const singleWb = XLSX.utils.book_new();
    const singleWs = XLSX.utils.aoa_to_sheet([headers, ...dayRows]);
    XLSX.utils.book_append_sheet(singleWb, singleWs, 'Attendance-Master');
    const dayBuffer = XLSX.write(singleWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const parseResult = parsePetpoojaAttendanceBuffer(dayBuffer, `attendo_backfill_${bDate}.xlsx`);
    const mappedRows: any[] = [];
    let fdCount = 0;
    let hdCount = 0;
    let absentCount = 0;

    for (const rec of parseResult.records) {
      const matchedEmp = empByPetpoojaId.get(rec.petpoojaEmpId);
      if (!matchedEmp) {
        throw new Error(`Unmapped petpooja_emp_id=${rec.petpoojaEmpId} on ${bDate}`);
      }
      if (matchedEmp.is_attendance_exempt || matchedEmp.is_contractor_aggregate) {
        continue;
      }
      if (rec.status === 'FD') fdCount++;
      else if (rec.status === 'HD') hdCount++;
      else absentCount++;

      mappedRows.push({
        employee_id: matchedEmp.id,
        business_date: bDate,
        status: rec.status,
        shift_multiplier: rec.shiftMultiplier,
        source: 'petpooja_biometric',
        petpooja_emp_id: rec.petpoojaEmpId,
        punch_in: rec.punchIn,
        punch_out: rec.punchOut,
        working_hours: rec.workingHours,
        break_hours: rec.breakHours,
        notes: `Historical Attendo backfill (${bDate})`,
        marked_by: ADMIN_USER_ID,
      });
    }

    // Deterministic content checksum so re-runs skip identical already-imported days
    const contentChecksum = crypto
      .createHash('sha256')
      .update(JSON.stringify(mappedRows.map((r) => [r.petpooja_emp_id, r.status, r.punch_in, r.punch_out])))
      .digest('hex');

    const [{ data: existingBatch }, { count: liveCount }] = await Promise.all([
      admin
        .from('attendance_import_batches')
        .select('id, file_checksum, mapped_count')
        .eq('business_date', bDate)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      admin
        .from('attendance')
        .select('id', { count: 'exact', head: true })
        .eq('business_date', bDate),
    ]);

    if (
      existingBatch &&
      existingBatch.file_checksum === contentChecksum &&
      Number(liveCount || 0) === mappedRows.length
    ) {
      skippedIdempotentDays++;
      continue;
    }

    const batchPayload = {
      business_date: bDate,
      file_name: `attendo_backfill_${bDate}.xlsx`,
      file_checksum: contentChecksum,
      record_count: mappedRows.length,
      mapped_count: mappedRows.length,
      unmapped_count: 0,
      fd_count: fdCount,
      hd_count: hdCount,
      absent_count: absentCount,
      report_structure: 'ATTENDANCE_MASTER',
      source: 'petpooja_biometric',
      imported_by: ADMIN_USER_ID,
    };

    const { error: rpcErr } = await admin.rpc('fn_import_biometric_attendance_atomic', {
      p_batch: batchPayload,
      p_records: mappedRows,
      p_overwrite: true,
    });
    if (rpcErr) {
      throw new Error(`Attendo atomic import failed on ${bDate}: ${rpcErr.message}`);
    }
    importedDays++;
  }
  console.log(`✓ Attendo import complete: ${importedDays} days imported, ${skippedIdempotentDays} days skipped (already matching).`);

  // 2d. Guardrail 2: sync leaving_date for all non-Active staff (excluding exempt/contractor)
  const { data: nonActiveEmps } = await admin
    .from('employees')
    .select('id, employment_status, leaving_date')
    .in('employment_status', ['Inactive', 'Left', 'Resigned', 'Terminated']);

  for (const emp of nonActiveEmps || []) {
    await admin.rpc('fn_sync_employee_leaving_date', {
      p_employee_id: emp.id,
      p_fallback_date: emp.leaving_date || '2026-10-31',
    });
  }
  console.log(`✓ Guardrail 2: Synced leaving_date for ${(nonActiveEmps || []).length} non-Active employees.`);

  // 2e. Re-sync 2026-11 payroll & run FIFO allocation for all employees
  const syncRes = await syncMonthAttendanceToPeriods(admin, '2026-11');
  if (!syncRes.success) {
    throw new Error(`2026-11 payroll sync failed: ${syncRes.message}`);
  }
  console.log(`✓ ${syncRes.message}`);
}

async function runStep3KotItemwise(admin: ReturnType<typeof createAdminClient>): Promise<void> {
  console.log('\n--- STEP 3: KOT Itemwise (2026-11-26 ONLY) ---');
  const buf = fs.readFileSync(FILES.kot);
  const parsed = parseKotItemwiseBuffer(buf, path.basename(FILES.kot));
  if (parsed.businessDate !== '2026-11-26') {
    throw new Error(`Expected KOT businessDate=2026-11-26, got ${parsed.businessDate}`);
  }

  const [{ data: existingBatch }, { count: existingCount }] = await Promise.all([
    admin
      .from('sales_import_batches')
      .select('id, file_checksum, record_count')
      .eq('business_date', parsed.businessDate)
      .eq('report_type', 'KOT_ITEMWISE')
      .maybeSingle(),
    admin
      .from('sales_kot_items')
      .select('id', { count: 'exact', head: true })
      .eq('business_date', parsed.businessDate),
  ]);

  if (existingBatch && existingBatch.file_checksum === parsed.fileChecksum && existingCount === parsed.recordCount) {
    console.log(`✓ KOT Itemwise for ${parsed.businessDate} already present (${existingCount} rows). Skipping.`);
    return;
  }

  if (existingBatch) {
    await admin.from('sales_kot_items').delete().eq('business_date', parsed.businessDate);
    await admin.from('sales_import_batches').delete().eq('id', existingBatch.id);
  }

  const { data: newBatch, error: batchErr } = await admin
    .from('sales_import_batches')
    .insert({
      report_type: 'KOT_ITEMWISE',
      business_date: parsed.businessDate,
      file_name: path.basename(FILES.kot),
      file_checksum: parsed.fileChecksum,
      record_count: parsed.recordCount,
      total_net_sales: parsed.totalNetSales,
      total_gross_sales: parsed.totalGrossSales,
      raw_metadata: parsed.metadata,
      imported_by: ADMIN_USER_ID,
    })
    .select('*')
    .single();
  if (batchErr || !newBatch) throw new Error(`KOT batch insert failed: ${batchErr?.message}`);

  const { data: dayOrders } = await admin
    .from('sales_orders')
    .select('id, kot_numbers')
    .eq('business_date', parsed.businessDate);

  const kotOrderMap = new Map<string, string>();
  for (const o of dayOrders || []) {
    if (!o.kot_numbers) continue;
    for (const token of String(o.kot_numbers).split(',')) {
      const k = token.trim();
      if (k && !kotOrderMap.has(k)) {
        kotOrderMap.set(k, o.id);
      }
    }
  }

  const kotPayload = parsed.data.map((item) => ({
    batch_id: newBatch.id,
    business_date: parsed.businessDate,
    kot_id: String(item.kot_id).trim(),
    order_type: item.order_type || null,
    table_no: item.table_no || null,
    server_name: item.server_name || null,
    item_name: item.item_name,
    qty: Number(item.qty || 1),
    price: Number(item.price || 0),
    item_status: item.item_status,
    punch_time: item.punch_time,
    prepared_time: item.prepared_time || null,
    prep_time_mins: item.prep_time_mins,
    line_index: item.line_index,
    sales_order_id: kotOrderMap.get(String(item.kot_id).trim()) || null,
  }));

  for (let i = 0; i < kotPayload.length; i += 200) {
    const { error: insErr } = await admin.from('sales_kot_items').insert(kotPayload.slice(i, i + 200));
    if (insErr) throw new Error(`KOT items insert failed: ${insErr.message}`);
  }

  const linked = kotPayload.filter((k) => k.sales_order_id !== null).length;
  console.log(
    `✓ KOT Itemwise imported: ${kotPayload.length} rows, ${parsed.metadata.uniqueKots} unique KOTs, ${parsed.metadata.cancelledCount} Cancelled, ${linked}/${kotPayload.length} linked to sales_orders.`
  );
}

async function runStep4MultidayExports(admin: ReturnType<typeof createAdminClient>): Promise<void> {
  console.log('\n--- STEP 4: 5 Multi-Day Petpooja Exports (2026-09-01..2026-11-28) ---');
  // Order Print Counts BEFORE Order Audit so delay_after_print_mins computes against first print_timing!
  const targets = [
    { label: 'Order Print Count Report', file: FILES.printCount },
    { label: 'Order Audit: Item Wise', file: FILES.orderAudit },
    { label: 'Due Payment Report', file: FILES.duePayment },
    { label: 'Complimentary Orders Summary', file: FILES.complimentary },
    { label: 'Discounted Orders Summary', file: FILES.discounted },
  ];

  for (const t of targets) {
    const buf = fs.readFileSync(t.file);
    const parsed = parseMultidayBuffer(buf, path.basename(t.file));
    const preview = await buildMultidayDiffPreview(admin, parsed);

    if (preview.newRecords.length === 0 && preview.changedRecords.length === 0) {
      console.log(
        `✓ ${t.label} (${parsed.reportType}): 0 new, 0 changed, ${preview.unchangedRecords.length} unchanged. Skipping.`
      );
      continue;
    }

    const res = await applyMultidayDiff(admin, ADMIN_USER_ID, {
      reportType: preview.reportType,
      fileName: preview.fileName,
      fileChecksum: preview.fileChecksum,
      dateFrom: preview.dateFrom,
      dateTo: preview.dateTo,
      totalParsed: preview.summary.totalParsed,
      unchangedCount: preview.summary.unchangedCount,
      selectedNewKeys: preview.newRecords.map((r) => r.key),
      selectedChangedKeys: preview.changedRecords.map((r) => r.key),
      newRecords: preview.newRecords,
      changedRecords: preview.changedRecords,
    });

    console.log(
      `✓ ${t.label} (${parsed.reportType}): inserted=${res.insertedCount}, updated=${res.updatedCount}, unchanged=${res.unchangedCount}`
    );
  }
}

async function main() {
  assertPdfDatasetTotals();
  const admin = createAdminClient();
  const org = await loadOrgMasters(admin);

  await runStep1SepOctReconciliation(admin, org);
  await runStep2AttendoBackfill(admin, org);
  await runStep3KotItemwise(admin);
  await runStep4MultidayExports(admin);

  console.log('\n=== M5 Historical Backfill Complete ===');
}

main().catch((err) => {
  console.error('M5 Backfill Error:', err);
  process.exit(1);
});
