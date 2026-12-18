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
  limits:{fileSize:25*1024*1024},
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

async function listFiles(){
  if(!drive)throw Error("Google Drive is not configured");
  const result=await drive.files.list({
    q:"'"+process.env.GOOGLE_DRIVE_FOLDER_ID+"' in parents and trashed=false",
    fields:"files(id,name,mimeType,createdTime)",
    orderBy:"createdTime desc",
    pageSize:100
  });
  return result.data.files||[];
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

app.delete("/api/admin/files/:id",auth,async(req,res)=>{
  try{
    if(!drive)throw Error("Google Drive is not configured");
    await drive.files.delete({fileId:req.params.id});
    res.json({ok:true});
  }catch(error){console.error("Drive delete failed:",error.message);res.status(500).json({error:"Could not remove file."})}
});

const port = process.env.PORT || 4000;

app.listen(port, "0.0.0.0", () => {
  console.log("Interior Galaxy API listening on " + port);
});
