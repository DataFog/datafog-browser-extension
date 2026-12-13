"""Synthetic issue-112 corpus. Run with reportlab and pillow; no real data."""
from pathlib import Path
import json, hashlib, random, os
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.utils import ImageReader
from PIL import Image, ImageDraw, ImageFont
out=Path('e2e/pdf-fixtures/evaluation');out.mkdir(parents=True,exist_ok=True)
font=os.environ.get('PDF_EVAL_FONT', '/System/Library/Fonts/Supplemental/Arial.ttf' if Path('/System/Library/Fonts/Supplemental/Arial.ttf').exists() else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')
pdfmetrics.registerFont(TTFont('Evaluation',font))
people=[('Elena Marquez','731 Willow Avenue','Austin, TX 78701'),('David Chen','62 Maple Street','Seattle, WA 98101'),('Amara Okafor','94 Cedar Road','London SW1A 1AA'),('Luc Martin','18 Rue des Fleurs','75002 Paris'),('Hana Sato','27 Sakura Street','Tokyo 100-0001'),('José Muñoz','85 Oak Lane','Denver, CO 80203'),('Zoë García','49 Birch Drive','Boston, MA 02110'),('Priya Shah','16 Garden Road','Mumbai 400001'),('Noah Williams','206 Pine Street','Portland, OR 97201'),('Sofia Rossi','33 Via Roma','00184 Rome')]
kinds=['Credit card statement','Bank statement','Invoice','Financial report','Contract','Business correspondence']
manifest=[]
for i in range(20):
 rng=random.Random(11200+i)
 name,street,city=people[i%10];kind=kinds[i%6]
 email=f'contact{i+1}@example.org';phone=f'(202) 555-{100+i:04d}';account=str(6382000000+i)
 amount=f'${rng.randint(2,9)},{rng.randint(100,999)}.{rng.randint(10,99)}'
 left=[kind,name,street,city,email,phone,'Account number: '+account]
 right=['BALANCE SUMMARY','Previous balance '+amount,'Payment received -'+amount,'Purchases $3,275.19','Fees $0.00']
 transactions=[f'Dec {j+1:02d}  Studio Supply {j+1:02d}  ${10+j*3}.{20+j:02d}' for j in range(4)]
 layout=['single','columns','table','mixed','scanned'][i%5]
 path=out/f'document-{i+1:02d}.pdf';c=canvas.Canvas(str(path),pagesize=(612,792),invariant=1)
 c.setFont('Evaluation',11)
 positions=[]
 for j,line in enumerate(left):positions.append((36,740-j*23,line))
 for j,line in enumerate(right):positions.append((320 if layout in ['columns','table'] else 36,(740 if layout in ['columns','table'] else 540)-j*23,line))
 for j,line in enumerate(transactions):positions.append((36,370-j*23,line))
 if layout in ['scanned','mixed']:
  im=Image.new('RGB',(1224,1584),'white');draw=ImageDraw.Draw(im);f=ImageFont.truetype(font,22)
  for x,y,line in positions:
   if layout=='mixed' and y>600:c.drawString(x,y,line)
   else:draw.text((x*2,(792-y)*2-22),line,font=f,fill='black')
  c.drawImage(ImageReader(im),0,0,612,792,mask='auto') if layout=='scanned' else c.drawImage(ImageReader(im.crop((0,384,1224,1584))),0,0,612,600)
 else:
  for x,y,line in positions:c.drawString(x,y,line)
 c.showPage();c.save()
 manifest.append({'file':path.name,'split':'validation' if i>=15 else 'development','layout':layout,'kind':kind,'sensitive':[{'type':t,'text':v} for t,v in [('PERSON',name),('ADDRESS',street),('ADDRESS',city),('EMAIL',email),('PHONE',phone),('ACCOUNT_NUMBER',account)]],'financial':[amount,'-'+amount,'$3,275.19','$0.00'],'transactions':transactions,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
(out/'manifest.json').write_text(json.dumps(manifest,indent=2,ensure_ascii=False)+'\n')
print('Generated 20 synthetic PDFs; 16–20 reserved until implementation is complete.')

# Six additional narrative/line-item documents exercise more than contact cards.
# These are challenge fixtures created after implementation, never tuning inputs.
from textwrap import wrap
challenges=[
 ('Services contract','Maya Thompson','51 Silver Avenue','Chicago, IL 60601',[
 'This services agreement covers monthly equipment maintenance and inspection. The provider will document each inspection and notify the customer of required repairs.',
 'Work begins on December 15, 2026. The monthly service fee is $1,108.45. Either party may end this agreement with thirty days of written notice.'], 'single'),
 ('Business correspondence','Omar Haddad','23 Lindenstrasse','10115 Berlin',[
 'Dear customer, we have reviewed your shipment inquiry and confirmed that the replacement items will arrive during the next business week.',
 'Your original payment of $2,108.45 remains credited to this order. Please retain this letter with your purchase records. No additional payment is required.'], 'columns'),
 ('Consulting invoice','Aisha Rahman','92 Meadow Road','Bristol BS1 4DJ',[
 'Invoice issued December 12, 2026. Payment is due within thirty days. The services below were completed during the November reporting period.',
 'Description                         Hours        Amount',
 'Research and analysis               12           $1,200.00',
 'Implementation review               8            $800.00',
 'Workshop preparation                4            $400.00',
 'Invoice total                                    $2,400.00'], 'table'),
 ('Quarterly financial report','Mateo Silva','24 Rua das Flores','1100-195 Lisbon',[
 'The finance team reconciled all entries against the ledger. Operating expenses declined this quarter while service revenue remained stable.',
 'Category                            Current       Prior',
 'Revenue                             $8,108.45      $7,300.00',
 'Operating expenses                  $3,200.00      $3,600.00',
 'Net income                          $4,908.45      $3,700.00'], 'table'),
 ('Bank account correspondence','Erik Lindström','17 Park Lane','Stockholm 114 28',[
 'The enclosed reconciliation explains the balance carried forward from your prior statement. A payment of $6,108.45 was credited on December 9, 2026.',
 'The opening balance was $9,308.45. Following the credited payment, the remaining balance is $3,200.00. Contact the service team if your records differ.'], 'scanned'),
 ('Equipment rental agreement','Nadia Petrova','63 Forest Road','Toronto ON M5V 2T6',[
 'The customer agrees to return the equipment in working condition by December 31, 2026. Ordinary wear is included in the rental fee.',
 'The refundable deposit is $5,108.45. The weekly rental fee is $240.00. Any approved extension will be documented separately.'], 'mixed'),
]
for idx,(kind,name,street,city,body,layout) in enumerate(challenges,21):
 email=f'contact{idx}@example.org';phone=f'(202) 555-{100+idx:04d}';account=str(6382000000+idx)
 positions=[(36,750,kind),(36,720,name),(36,698,street),(36,676,city),(36,654,email),(36,632,phone),(36,610,'Account number: '+account)]
 y=720 if layout=="columns" else 555
 for paragraph in body:
  lines=wrap(paragraph,41 if layout=="columns" else 84) if '   ' not in paragraph else [paragraph]
  for line in lines:positions.append((310 if layout=="columns" else 36,y,line));y-=18
  y-=12
 path=out/f'document-{idx:02d}.pdf';c=canvas.Canvas(str(path),pagesize=(612,792),invariant=1);c.setFont('Evaluation',10)
 if layout in ['scanned','mixed']:
  im=Image.new('RGB',(1224,1584),'white');draw=ImageDraw.Draw(im);font_pil=ImageFont.truetype(font,20)
  for x,y,line in positions:
   if layout=='mixed' and y>600:c.drawString(x,y,line)
   else:draw.text((x*2,(792-y)*2-20),line,font=font_pil,fill='black')
  if layout=='scanned':c.drawImage(ImageReader(im),0,0,612,792)
  else:c.drawImage(ImageReader(im.crop((0,384,1224,1584))),0,0,612,600)
 else:
  for x,y,line in positions:c.drawString(x,y,line)
 c.showPage();c.save()
 manifest.append({'file':path.name,'split':'challenge','layout':layout,'kind':kind,'sensitive':[{'type':t,'text':v} for t,v in [('PERSON',name),('ADDRESS',street),('ADDRESS',city),('EMAIL',email),('PHONE',phone),('ACCOUNT_NUMBER',account)]],'transactions':[],'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
(out/'manifest.json').write_text(json.dumps(manifest,indent=2,ensure_ascii=False)+'\n')
print('Added six narrative and line-item challenge documents; implementation remains frozen.')
