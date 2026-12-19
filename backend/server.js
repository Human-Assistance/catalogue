const express=require("express");
const cors=require("cors");
const helmet=require("helmet");
const rateLimit=require("express-rate-limit");
const bcrypt=require("bcryptjs");
const jwt=require("jsonwebtoken");
const multer=require("multer");
const {google}=require("googleapis");
const {Readable}=require("stream");

const app=express();
app.use(helmet({crossOriginResourcePolicy:{policy:"cross-origin"}}));
// Render runs Express behind a trusted reverse proxy.
app.set("trust proxy",1);
app.use(cors({origin:(process.env.CORS_ORIGIN||"").split(",").map(s=>s.trim()).filter(Boolean),credentials:false}));
app.use(express.json({limit:"1mb"}));
app.use("/api",rateLimit({windowMs:15*60*1000,limit:120}));

const required=["ADMIN_EMAIL","ADMIN_PASSWORD_HASH","JWT_SECRET","GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET","GOOGLE_REFRESH_TOKEN","GOOGLE_DRIVE_FOLDER_ID","CORS_ORIGIN"];
for(const key of required)if(!process.env[key])console.warn("Missing environment variable:",key);

let drive;
try{
  const oauth2=new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID,process.env.GOOGLE_CLIENT_SECRET);
  oauth2.setCredentials({refresh_token:process.env.GOOGLE_REFRESH_TOKEN});
  drive=google.drive({version:"v3",auth:oauth2});
}catch(error){console.error("Google Drive OAuth could not be initialized:",error.message)}

const upload=multer({
  storage:multer.memoryStorage(),
  limits:{fileSize:10*1024*1024},
  fileFilter:(req,file,cb)=>cb(null,/^(image\/(jpeg|png|webp|gif)|application\/pdf)$/.test(file.mimetype))
});

function auth(req,res,next){
  try{
    const header=req.headers.authorization||"";
    const token=header.startsWith("Bearer ")?header.slice(7):"";
    req.admin=jwt.verify(token,process.env.JWT_SECRET);
    next();
  }catch(error){res.status(401).json({error:"Please sign in again."})}
}

app.get("/api/health",(req,res)=>res.json({ok:true,service:"Interior Galaxy API",driveConfigured:!!drive}));

app.post("/api/admin/login",async(req,res)=>{
  const {email,password}=req.body||{};
  if(!email||!password||email.toLowerCase()!==String(process.env.ADMIN_EMAIL||"").toLowerCase())
    return res.status(401).json({error:"Invalid email or password."});
  const valid=await bcrypt.compare(password,process.env.ADMIN_PASSWORD_HASH||"");
  if(!valid)return res.status(401).json({error:"Invalid email or password."});
  res.json({token:jwt.sign({email},process.env.JWT_SECRET,{expiresIn:"8h"})});
});


const DATA_FILE_NAME="interior-galaxy-site-data.json";
const DEFAULT_SITE_DATA={products:["FRB Ply"],deletedCatalogues:[],social:{instagram:"",facebook:"",google:""},enquiries:[]};
async function getDataFile(){
  const result=await drive.files.list({q:"'"+process.env.GOOGLE_DRIVE_FOLDER_ID+"' in parents and name='"+DATA_FILE_NAME+"' and trashed=false",fields:"files(id,name)",pageSize:1});
  return (result.data.files||[])[0]||null;
}
async function readSiteData(){
  if(!drive)throw Error("Google Drive is not configured");
  const file=await getDataFile();
  if(!file)return JSON.parse(JSON.stringify(DEFAULT_SITE_DATA));
  const result=await drive.files.get({fileId:file.id,alt:"media"},{responseType:"stream"});
  const chunks=[];
  for await(const chunk of result.data)chunks.push(Buffer.from(chunk));
  try{
    const parsed=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return {products:Array.isArray(parsed.products)?parsed.products:["FRB Ply"],deletedCatalogues:Array.isArray(parsed.deletedCatalogues)?parsed.deletedCatalogues:[],social:parsed.social||{},enquiries:Array.isArray(parsed.enquiries)?parsed.enquiries:[]};
  }catch(error){console.error("Site data file could not be parsed:",error.message);return JSON.parse(JSON.stringify(DEFAULT_SITE_DATA))}
}
async function writeSiteData(data){
  if(!drive)throw Error("Google Drive is not configured");
  const file=await getDataFile();
  const media={mimeType:"application/json",body:Readable.from(Buffer.from(JSON.stringify(data,null,2)))};
  if(file)await drive.files.update({fileId:file.id,media,fields:"id"});
  else await drive.files.create({requestBody:{name:DATA_FILE_NAME,parents:[process.env.GOOGLE_DRIVE_FOLDER_ID],mimeType:"application/json"},media,fields:"id"});
}
function cleanProduct(value){
  if(typeof value==="string")return {name:value,googleUrl:"",imageId:""};
  const item=value&&typeof value==="object"?value:{};
  return {name:String(item.name||"").trim().slice(0,150),googleUrl:cleanSocial(item.googleUrl),imageId:String(item.imageId||"").slice(0,200),imageUrl:cleanSocial(item.imageUrl),bannerId:String(item.bannerId||"").slice(0,200),bannerUrl:cleanSocial(item.bannerUrl),pdfId:String(item.pdfId||"").slice(0,200),pdfUrl:cleanSocial(item.pdfUrl),deletedAt:String(item.deletedAt||"").slice(0,50)};
}
function publicSiteData(data){return {products:(Array.isArray(data.products)?data.products:["FRB Ply"]).map(cleanProduct).filter(p=>p.name),social:data.social||{}}}
function cleanSocial(value){const v=String(value||"").trim();if(!v)return "";try{const u=new URL(v);return ["http:","https:"].includes(u.protocol)?v:""}catch{return ""}}

async function listFiles(){
  if(!drive)throw Error("Google Drive is not configured");
  const result=await drive.files.list({
    q:"'"+process.env.GOOGLE_DRIVE_FOLDER_ID+"' in parents and trashed=false",
    fields:"files(id,name,mimeType,createdTime)",
    orderBy:"createdTime desc",
    pageSize:100
  });
  return (result.data.files||[]).filter(file=>file.name!==DATA_FILE_NAME);
}

app.get("/api/files",async(req,res)=>{
  try{
    res.set("Cache-Control","public, max-age=60");
    res.json(await listFiles());
  }catch(error){console.error("Drive list failed:",error.message);res.status(503).json({error:"Gallery temporarily unavailable."})}
});

app.get("/api/files/:id/preview",async(req,res)=>{
  try{
    if(!drive)throw Error("Google Drive is not configured");
    const meta=await drive.files.get({fileId:req.params.id,fields:"id,name,mimeType"});
    if(!["image/jpeg","image/png","image/webp","image/gif","application/pdf"].includes(meta.data.mimeType))
      return res.sendStatus(415);
    const file=await drive.files.get({fileId:req.params.id,alt:"media"},{responseType:"stream"});
    res.set("Content-Type",meta.data.mimeType);
    res.set("Content-Disposition","inline");
    res.set("X-Content-Type-Options","nosniff");
    res.set("Cache-Control","private, max-age=300");
    file.data.on("error",()=>{if(!res.headersSent)res.sendStatus(502);else res.destroy()});
    file.data.pipe(res);
  }catch(error){console.error("Drive preview failed:",error.message);res.sendStatus(404)}
});

app.get("/api/admin/files",auth,async(req,res)=>{
  try{res.json(await listFiles())}
  catch(error){console.error("Admin file list failed:",error.message);res.status(503).json({error:"Could not list files."})}
});

async function listDeletedFiles(){
  if(!drive)throw Error("Google Drive is not configured");
  const result=await drive.files.list({q:"'"+process.env.GOOGLE_DRIVE_FOLDER_ID+"' in parents and trashed=true",fields:"files(id,name,mimeType,createdTime)",orderBy:"createdTime desc",pageSize:100});
  return result.data.files||[];
}
app.get("/api/admin/trash",auth,async(req,res)=>{try{res.json({files:await listDeletedFiles()})}catch(error){console.error("Deleted files list failed:",error.message);res.status(503).json({error:"Could not load deleted files."})}});
app.post("/api/admin/trash/files/:id/restore",auth,async(req,res)=>{try{await drive.files.update({fileId:req.params.id,requestBody:{trashed:false},fields:"id,trashed"});res.json({ok:true})}catch(error){console.error("File restore failed:",error.message);res.status(500).json({error:"Could not restore file."})}});
app.delete("/api/admin/trash/files/:id",auth,async(req,res)=>{try{await drive.files.delete({fileId:req.params.id});res.json({ok:true})}catch(error){console.error("Permanent file delete failed:",error.message);res.status(500).json({error:"Could not permanently delete file."})}});

app.post("/api/admin/upload",auth,upload.single("file"),async(req,res)=>{
  try{
    if(!drive)throw Error("Google Drive is not configured");
    if(!req.file)return res.status(400).json({error:"Choose a JPG, PNG, WEBP, GIF or PDF file."});
    const name=String(req.body.title||req.file.originalname).replace(/[\\/:*?"<>|]/g,"-");
    const result=await drive.files.create({
      requestBody:{name,parents:[process.env.GOOGLE_DRIVE_FOLDER_ID]},
      media:{mimeType:req.file.mimetype,body:Readable.from(req.file.buffer)},
      fields:"id,name,mimeType"
    });
    res.status(201).json(result.data);
  }catch(error){console.error("Drive upload failed:",error.message);res.status(500).json({error:"Upload failed. Check OAuth access and Drive folder permissions."})}
});

app.patch("/api/admin/files/:id",auth,async(req,res)=>{
  try{
    if(!drive)throw Error("Google Drive is not configured");
    const name=String((req.body||{}).name||"").trim().slice(0,150);
    if(!name)return res.status(400).json({error:"File name is required."});
    const result=await drive.files.update({fileId:req.params.id,requestBody:{name},fields:"id,name,mimeType,createdTime"});
    res.json(result.data);
  }catch(error){console.error("Drive rename failed:",error.message);res.status(500).json({error:"Could not rename file."})}
});

app.delete("/api/admin/files/:id",auth,async(req,res)=>{
  try{
    if(!drive)throw Error("Google Drive is not configured");
    await drive.files.update({fileId:req.params.id,requestBody:{trashed:true},fields:"id,trashed"});
    res.json({ok:true});
  }catch(error){console.error("Drive delete failed:",error.message);res.status(500).json({error:"Could not remove file."})}
});


app.get("/api/admin/google-images",auth,async(req,res)=>{
  try{
    const q=String(req.query.q||"").trim().slice(0,150);
    if(!q)return res.status(400).json({error:"Enter a catalogue name to search."});
    if(!process.env.GOOGLE_CSE_API_KEY||!process.env.GOOGLE_CSE_CX)return res.status(503).json({error:"Google image search is not configured. Add GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX to the Render backend environment."});
    const response=await fetch("https://www.googleapis.com/customsearch/v1?"+new URLSearchParams({key:process.env.GOOGLE_CSE_API_KEY,cx:process.env.GOOGLE_CSE_CX,q,searchType:"image",num:"8",safe:"active"}));
    const data=await response.json();
    if(!response.ok)throw Error(data.error?.message||"Google image search failed.");
    res.json({items:(data.items||[]).map(item=>({title:item.title||q,link:item.link,thumbnail:item.image?.thumbnailLink||item.link})).filter(item=>item.link)});
  }catch(error){console.error("Google image search failed:",error.message);res.status(503).json({error:"Google image search is unavailable. You can open Google Images and paste an image URL instead."})}
});

app.get("/api/public/site-data",async(req,res)=>{
  try{const data=await readSiteData();res.set("Cache-Control","public, max-age=30");res.json(publicSiteData(data))}
  catch(error){console.error("Public site data read failed:",error.message);res.status(503).json({error:"Website information is temporarily unavailable."})}
});
app.get("/api/admin/site-data",auth,async(req,res)=>{
  try{const data=await readSiteData();res.json({...publicSiteData(data),deletedCatalogues:(data.deletedCatalogues||[]).map(cleanProduct).filter(p=>p.name)})}
  catch(error){console.error("Admin site data read failed:",error.message);res.status(503).json({error:"Could not load website settings."})}
});
app.put("/api/admin/site-data",auth,async(req,res)=>{
  try{
    const incoming=req.body||{};
    const products=Array.isArray(incoming.products)?incoming.products.map(cleanProduct).filter(x=>x.name).slice(0,100):["FRB Ply"].map(cleanProduct);
    const current=await readSiteData();
    const social=incoming.social||{};
    const deletedCatalogues=Array.isArray(incoming.deletedCatalogues)?incoming.deletedCatalogues.map(cleanProduct).filter(x=>x.name).slice(0,500):(current.deletedCatalogues||[]);
    const data={products,deletedCatalogues,social:current.social||{instagram:"",facebook:"",google:""},enquiries:Array.isArray(current.enquiries)?current.enquiries:[]};
    await writeSiteData(data);res.json({...publicSiteData(data),deletedCatalogues:data.deletedCatalogues});
  }catch(error){console.error("Site settings save failed:",error.message);res.status(500).json({error:"Could not save website settings."})}
});
app.post("/api/public/enquiries",async(req,res)=>{
  try{
    const body=req.body||{};
    const name=String(body.name||"").trim().slice(0,100),phone=String(body.phone||"").trim().slice(0,30),email=String(body.email||"").trim().slice(0,150),message=String(body.message||"").trim().slice(0,3000);
    if(!name||!phone||!message)return res.status(400).json({error:"Please provide your name, phone number and message."});
    const data=await readSiteData();if(!Array.isArray(data.enquiries))data.enquiries=[];
    data.enquiries.unshift({id:require("crypto").randomUUID(),name,phone,email,message,createdAt:new Date().toISOString()});
    data.enquiries=data.enquiries.slice(0,500);
    await writeSiteData(data);res.status(201).json({ok:true});
  }catch(error){console.error("Enquiry save failed:",error.message);res.status(503).json({error:"Your enquiry could not be saved right now. Please contact us on WhatsApp."})}
});
app.get("/api/admin/enquiries",auth,async(req,res)=>{
  try{const data=await readSiteData();res.json(Array.isArray(data.enquiries)?data.enquiries:[])}
  catch(error){console.error("Enquiry list failed:",error.message);res.status(503).json({error:"Could not load enquiries."})}
});
app.delete("/api/admin/enquiries/:id",auth,async(req,res)=>{
  try{const data=await readSiteData();data.enquiries=(data.enquiries||[]).filter(item=>item.id!==req.params.id);await writeSiteData(data);res.json({ok:true})}
  catch(error){console.error("Enquiry delete failed:",error.message);res.status(500).json({error:"Could not delete enquiry."})}
});

// Return a clear response when Multer rejects files above the 10 MB limit.
app.use((error,req,res,next)=>{
  if(error&&error.code==="LIMIT_FILE_SIZE")return res.status(413).json({error:"File is too large. Maximum upload size is 10 MB."});
  if(error instanceof multer.MulterError)return res.status(400).json({error:"Upload failed. Please check the selected file."});
  next(error);
});

const port = process.env.PORT || 4000;

app.listen(port, "0.0.0.0", () => {
  console.log("Interior Galaxy API listening on " + port);
});
